/**
 * Google Contacts sync (owner 2026-12-14), PR 2: the owner's choices on a dry run, APPLYING them, UNDOING an apply, and
 * AUTOMATIC saving.
 *
 *  - Choices: on the latest dry run, CREATE and RENAME are applied unless the owner skips them; a REVIEW waits until the
 *    owner chooses "create a new contact", "rename your contact" or "skip". A skip is remembered (GoogleContactsSkip):
 *    later dry runs and automatic saving leave that person out.
 *  - Apply: reads the contacts again first. A contact changed in Google since the dry run is left as it is (CHANGED: run
 *    a new dry run). Creates in batches, renames one by one with Google's version (etag), at most WRITES_PER_MINUTE
 *    contact writes a minute. Every change is recorded (GoogleContactsChange). Nothing is ever deleted.
 *  - Undo (of one apply or automatic run): a renamed contact gets its old name back and a created contact is deleted —
 *    only when nobody changed it in Google since; otherwise it is left as it is (KEPT).
 *  - Automatic saving (only after a first apply, owner's switch): every 10 minutes when a registration changed (and once
 *    a day), creates contacts for NEW numbers and renames contacts this LMS saved earlier. Everything else waits.
 */
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { paginated } from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GoogleContactsClient } from './google-contacts.client.js';
import { contactsEnabled } from './google-contacts.config.js';
import { CLIENT_DATA_KEY, SHARED_WITH_HEAD_TEACHER, autoApplicable, displayNameOf, indexGoogle, keyOf, personKey, propose } from './google-contacts.rules.js';
import { GoogleContactsService } from './google-contacts.service.js';
import { PeopleApiError, type GooglePerson } from './people-api.js';

export type Choice = 'CREATE' | 'RENAME' | 'SKIP';
type Effective = 'CREATE' | 'RENAME' | null;

const CREATE_BATCH = 50;
/** Contact writes a minute (Google's per-user write quota is about 60; the rest is retried after 429 by the client). */
const WRITES_PER_MINUTE = 50;
const AUTO_EVERY_MS = 10 * 60_000;
const AUTO_DAILY_MS = 24 * 3_600_000;
const KEEP_QUIET_AUTO_RUNS = 20;
const RECONNECT = 'Google no longer accepts the connection. Connect the account again, then run it again.';

/** What an apply does for a proposal: the owner's choice, otherwise CREATE / RENAME as proposed (REVIEW waits). */
export function effective(p: { action: string; choice: string | null }): Effective {
  if (p.choice === 'SKIP') return null;
  if (p.choice === 'CREATE' || p.choice === 'RENAME') return p.choice;
  return p.action === 'CREATE' || p.action === 'RENAME' ? p.action : null;
}

/** Google's names entry, without what Google computes itself (restored on undo). */
function writableNames(names: GooglePerson['names']): GooglePerson['names'] {
  return names.map((n) => {
    const { displayName: _d, displayNameLastFirst: _l, metadata: _m, ...rest } = n as GooglePerson['names'][number] & { displayNameLastFirst?: string; metadata?: unknown };
    if ((rest.givenName || rest.familyName) && rest.unstructuredName) delete rest.unstructuredName;
    return rest;
  });
}

const stale = (e: unknown) => e instanceof PeopleApiError && (e.code === 'FAILED_PRECONDITION' || e.status === 409 || (e.status === 400 && /etag/i.test(e.message)));
const gone = (e: unknown) => e instanceof PeopleApiError && e.status === 404;
const words = (e: unknown) => (e instanceof PeopleApiError || e instanceof AppError ? e.message : 'Unexpected error.');

type ProposalRow = Prisma.GoogleContactsProposalGetPayload<object>;
interface Tally { toApply: number; created: number; renamed: number; changed: number; failed: number }

@Injectable()
export class GoogleContactsApplyService {
  private readonly logger = new Logger(GoogleContactsApplyService.name);
  private pending: Promise<void> = Promise.resolve();
  private writes: number[] = [];
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly client: GoogleContactsClient,
    private readonly audit: AuditService,
    private readonly contacts: GoogleContactsService,
  ) {}

  /** For the tests: wait for the apply / undo / automatic run started in the background. */
  idle(): Promise<void> { return this.pending; }

  /** At most WRITES_PER_MINUTE contact writes in any minute (not in the automated tests). */
  private async pace(n: number): Promise<void> {
    if (String(this.config.get('NODE_ENV') ?? process.env.NODE_ENV) === 'test') return;
    for (let i = 0; i < n; i++) {
      const now = Date.now();
      this.writes = this.writes.filter((t) => t > now - 60_000);
      if (this.writes.length >= WRITES_PER_MINUTE) await new Promise((r) => setTimeout(r, this.writes[0] + 60_000 - now + 50));
      this.writes.push(Date.now());
    }
  }

  // ── Choices ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** A dry run the owner can still choose on: succeeded and not applied yet. */
  private async openDryRun(runId: string) {
    const run = await this.prisma.googleContactsRun.findUnique({ where: { id: runId }, select: { id: true, kind: true, status: true } });
    if (!run) throw new NotFoundException('Run not found.');
    if (run.kind !== 'DRY_RUN' || run.status !== 'SUCCEEDED') throw new AppError(HttpStatus.CONFLICT, 'NOT_A_DRY_RUN', 'Choices are made on a finished dry run.');
    const applied = await this.prisma.googleContactsRun.findFirst({ where: { sourceRunId: runId, kind: 'APPLY' }, select: { id: true } });
    if (applied) throw new AppError(HttpStatus.CONFLICT, 'RUN_ALREADY_APPLIED', 'This dry run was already applied. Run a new dry run to make other changes.');
    return run;
  }

  private check(p: ProposalRow, choice: Choice | null) {
    if (!['CREATE', 'RENAME', 'REVIEW'].includes(p.action)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'CHOICE_NOT_POSSIBLE', `Nothing to choose for ${p.fullName}: ${p.action === 'NONE' ? 'the contact is already correct' : 'this person is not saved'}.`);
    }
    if (choice === 'RENAME' && !p.googleResourceName) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'CHOICE_NOT_POSSIBLE', `${p.fullName} has no single contact in Google to rename. Choose "create a new contact" or "skip".`);
    }
    if (choice !== null && choice !== 'SKIP' && !p.phone) throw new AppError(HttpStatus.BAD_REQUEST, 'CHOICE_NOT_POSSIBLE', `${p.fullName} has no usable phone number.`);
  }

  private async applyChoice(tx: Prisma.TransactionClient, p: ProposalRow, choice: Choice | null, user: AuthUser) {
    await tx.googleContactsProposal.update({ where: { id: p.id }, data: { choice, chosenById: choice ? user.id : null, chosenAt: choice ? new Date() : null } });
    const key = { phone_schoolKey_label_fullName: { phone: p.phone, schoolKey: p.schoolKey, label: p.label, fullName: p.fullName } };
    if (choice === 'SKIP' && p.phone) {
      await tx.googleContactsSkip.upsert({ where: key, create: { phone: p.phone, schoolKey: p.schoolKey, label: p.label, schoolName: p.schoolName, fullName: p.fullName, createdById: user.id }, update: {} });
    } else if (p.choice === 'SKIP' && p.phone) {
      await tx.googleContactsSkip.deleteMany({ where: { phone: p.phone, schoolKey: p.schoolKey, label: p.label, fullName: p.fullName } });
    }
  }

  /** The owner's choice for some proposals of a dry run (null = back to the default). */
  async choose(runId: string, ids: string[], choice: Choice | null, user: AuthUser) {
    await this.openDryRun(runId);
    const rows = await this.prisma.googleContactsProposal.findMany({ where: { runId, id: { in: ids } } });
    if (rows.length !== new Set(ids).size) throw new NotFoundException('Some of these entries are not in this dry run.');
    for (const p of rows) this.check(p, choice);
    await this.prisma.$transaction(async (tx) => {
      for (const p of rows) await this.applyChoice(tx, p, choice, user);
    }, { timeout: 60_000 });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_CHOICE', entity: 'GoogleContactsRun', entityId: runId, metadata: { choice, count: rows.length } });
    return { updated: rows.length, ...(await this.summary(runId)) };
  }

  /** What an apply of this dry run would do now. */
  async summary(runId: string) {
    const rows = await this.prisma.googleContactsProposal.findMany({ where: { runId }, select: { action: true, choice: true } });
    const eff = rows.map(effective);
    return {
      willCreate: eff.filter((e) => e === 'CREATE').length,
      willRename: eff.filter((e) => e === 'RENAME').length,
      reviewWaiting: rows.filter((r) => r.action === 'REVIEW' && !r.choice).length,
      skippedByYou: rows.filter((r) => r.choice === 'SKIP').length,
    };
  }

  // ── Apply ──────────────────────────────────────────────────────────────────────────────────────────────────────

  async startApply(runId: string, user: AuthUser) {
    const { account } = await this.contacts.accessToken();
    await this.openDryRun(runId);
    const latest = await this.prisma.googleContactsRun.findFirst({ where: { kind: 'DRY_RUN', status: 'SUCCEEDED' }, orderBy: { startedAt: 'desc' }, select: { id: true } });
    if (latest?.id !== runId) throw new AppError(HttpStatus.CONFLICT, 'NOT_LATEST_DRY_RUN', 'A newer dry run exists: apply the latest one.');
    const s = await this.summary(runId);
    if (s.willCreate + s.willRename === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_APPLY', 'Nothing is chosen to save: every entry is skipped, already correct or waiting for your review.');
    await this.contacts.assertIdle();
    const run = await this.prisma.googleContactsRun.create({
      data: { kind: 'APPLY', googleAccountEmail: account, startedById: user.id, sourceRunId: runId, counts: { toApply: s.willCreate + s.willRename, created: 0, renamed: 0, changed: 0, failed: 0 } },
      select: { id: true, kind: true, status: true, startedAt: true, sourceRunId: true, counts: true },
    });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_APPLY_STARTED', entity: 'GoogleContactsRun', entityId: run.id, metadata: { sourceRunId: runId, ...s } });
    this.pending = this.processApply(run.id, runId, user);
    return run;
  }

  private async processApply(applyId: string, sourceId: string, user: AuthUser) {
    const all = await this.prisma.googleContactsProposal.findMany({ where: { runId: sourceId }, orderBy: [{ schoolName: 'asc' }, { label: 'asc' }, { fullName: 'asc' }] });
    const todo = all.filter((p) => effective(p) !== null);
    const tally = await this.carryOut(applyId, todo, (p) => effective(p)!);
    if (tally) await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_APPLIED', entity: 'GoogleContactsRun', entityId: applyId, metadata: { sourceRunId: sourceId, ...tally } });
  }

  /**
   * Carry out proposals (apply or automatic run): read the contacts again, leave what changed since, create in batches,
   * rename one by one. Records each change and each proposal's result; the run's counts follow as it goes.
   */
  private async carryOut(runId: string, todo: ProposalRow[], what: (p: ProposalRow) => 'CREATE' | 'RENAME'): Promise<Tally | null> {
    const tally: Tally = { toApply: todo.length, created: 0, renamed: 0, changed: 0, failed: 0 };
    const progress = () => this.prisma.googleContactsRun.update({ where: { id: runId }, data: { counts: { ...tally } as unknown as Prisma.InputJsonValue } });
    const result = (p: ProposalRow, r: 'DONE' | 'CHANGED' | 'FAILED', detail: string | null) =>
      this.prisma.googleContactsProposal.update({ where: { id: p.id }, data: { result: r, resultDetail: detail, appliedAt: r === 'DONE' ? new Date() : null } });
    try {
      const { token } = await this.contacts.accessToken();
      const fresh = await this.contacts.readContacts(token);
      const index = indexGoogle(fresh);
      const byResource = new Map(fresh.map((c) => [c.resourceName, c]));
      const creates: ProposalRow[] = [];
      const renames: [ProposalRow, GooglePerson][] = [];
      const used = new Set<string>();
      for (const p of todo) {
        const kind = what(p);
        if (kind === 'CREATE') {
          const managed = index.byKey.get(keyOf(p));
          if (managed) { tally.changed++; await result(p, 'CHANGED', `A contact for this number already exists in Google ("${displayNameOf(managed)}"). Run a new dry run.`); continue; }
          if (p.action === 'CREATE' && p.reason !== SHARED_WITH_HEAD_TEACHER && index.byPhone.get(p.phone)?.length) { tally.changed++; await result(p, 'CHANGED', 'A contact with this number was added in Google since the dry run. Run a new dry run.'); continue; }
          creates.push(p);
        } else {
          const c = p.googleResourceName ? byResource.get(p.googleResourceName) : undefined;
          if (!c) { tally.changed++; await result(p, 'CHANGED', 'The contact is no longer in Google. Run a new dry run.'); continue; }
          if (displayNameOf(c) !== (p.googleCurrentName ?? '')) { tally.changed++; await result(p, 'CHANGED', `The contact was changed in Google since the dry run (now "${displayNameOf(c) || 'no name'}"). Run a new dry run.`); continue; }
          if (used.has(c.resourceName)) { tally.failed++; await result(p, 'FAILED', 'Another person was already saved on this contact in this run.'); continue; }
          used.add(c.resourceName);
          renames.push([p, c]);
        }
      }
      await progress();

      for (let i = 0; i < creates.length; i += CREATE_BATCH) {
        const batch = creates.slice(i, i + CREATE_BATCH);
        await this.pace(batch.length);
        let made: GooglePerson[];
        try {
          made = await this.client.get().createContacts(token, batch.map((p) => ({ name: p.targetName, phone: p.phone, clientData: [{ key: CLIENT_DATA_KEY, value: keyOf(p) }] })));
        } catch (e) {
          if (e instanceof PeopleApiError && e.reconnect) throw e;
          tally.failed += batch.length;
          for (const p of batch) await result(p, 'FAILED', words(e));
          await progress();
          continue;
        }
        await this.prisma.$transaction(async (tx) => {
          await tx.googleContactsChange.createMany({ data: batch.map((p, k) => ({
            runId, proposalId: p.id, kind: 'CREATED' as const, resourceName: made[k].resourceName, etagAfter: made[k].etag,
            schoolName: p.schoolName, label: p.label, fullName: p.fullName, phone: p.phone, newName: p.targetName,
          })) });
          await tx.googleContactsProposal.updateMany({ where: { id: { in: batch.map((p) => p.id) } }, data: { result: 'DONE', resultDetail: null, appliedAt: new Date() } });
        });
        tally.created += batch.length;
        await progress();
      }

      for (const [p, c] of renames) {
        await this.pace(1);
        try {
          // A contact this LMS already manages keeps its key (a teacher on the head teacher's number has its own).
          const clientData = c.clientData.some((d) => d.key === CLIENT_DATA_KEY) ? c.clientData : [...c.clientData, { key: CLIENT_DATA_KEY, value: personKey(p.phone) }];
          const after = await this.client.get().updateContact(token, c.resourceName, c.etag, { names: [{ givenName: p.targetName }], clientData });
          await this.prisma.$transaction([
            this.prisma.googleContactsChange.create({ data: {
              runId, proposalId: p.id, kind: 'RENAMED', resourceName: c.resourceName, etagAfter: after.etag, schoolName: p.schoolName, label: p.label,
              fullName: p.fullName, phone: p.phone, newName: p.targetName, previousName: displayNameOf(c), previousNames: writableNames(c.names) as unknown as Prisma.InputJsonValue,
            } }),
            this.prisma.googleContactsProposal.update({ where: { id: p.id }, data: { result: 'DONE', resultDetail: null, appliedAt: new Date() } }),
          ]);
          tally.renamed++;
        } catch (e) {
          if (e instanceof PeopleApiError && e.reconnect) throw e;
          if (stale(e) || gone(e)) { tally.changed++; await result(p, 'CHANGED', 'The contact was changed in Google while saving. Run a new dry run.'); }
          else { tally.failed++; await result(p, 'FAILED', words(e)); }
        }
        if ((tally.renamed + tally.changed + tally.failed) % 20 === 0) await progress();
      }
      await this.prisma.googleContactsRun.update({ where: { id: runId }, data: { status: 'SUCCEEDED', finishedAt: new Date(), counts: { ...tally } as unknown as Prisma.InputJsonValue } });
      return tally;
    } catch (e) {
      let message = words(e);
      if (e instanceof PeopleApiError && e.reconnect) { message = RECONNECT; await this.contacts.markReconnect(message); }
      this.logger.warn(`Google Contacts run ${runId} stopped: ${(e as Error).message}`);
      await this.prisma.googleContactsRun.update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), error: `${message} What was saved before stays saved (and can be undone).`, counts: { ...tally } as unknown as Prisma.InputJsonValue } }).catch(() => undefined);
      return null;
    }
  }

  // ── Changes and undo ───────────────────────────────────────────────────────────────────────────────────────────

  async changes(runId: string, q: { page?: number; limit?: number; status?: string }) {
    const run = await this.prisma.googleContactsRun.findUnique({ where: { id: runId }, select: { id: true } });
    if (!run) throw new NotFoundException('Run not found.');
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const where: Prisma.GoogleContactsChangeWhereInput = { runId, ...(q.status && { status: q.status as never }) };
    const [total, rows] = await Promise.all([
      this.prisma.googleContactsChange.count({ where }),
      this.prisma.googleContactsChange.findMany({
        where, orderBy: [{ schoolName: 'asc' }, { label: 'asc' }, { fullName: 'asc' }], skip: (page - 1) * limit, take: limit,
        select: { id: true, kind: true, status: true, schoolName: true, label: true, fullName: true, phone: true, newName: true, previousName: true, detail: true, createdAt: true, undoneAt: true },
      }),
    ]);
    return paginated(rows, total, page, limit);
  }

  async startUndo(runId: string, user: AuthUser) {
    await this.contacts.accessToken();
    const run = await this.prisma.googleContactsRun.findUnique({ where: { id: runId }, select: { id: true, kind: true, status: true, undoneAt: true } });
    if (!run) throw new NotFoundException('Run not found.');
    if (run.kind === 'DRY_RUN') throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_UNDO', 'A dry run changes nothing in Google: there is nothing to undo.');
    if (run.status === 'RUNNING') throw new AppError(HttpStatus.CONFLICT, 'RUN_IN_PROGRESS', 'Wait for this run to finish before undoing it.');
    const left = await this.prisma.googleContactsChange.count({ where: { runId, status: { in: ['DONE', 'UNDO_FAILED'] } } });
    if (!left) throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_UNDO', run.undoneAt ? 'This run was already undone.' : 'This run changed nothing in Google.');
    await this.contacts.assertIdle();
    await this.prisma.googleContactsRun.update({ where: { id: runId }, data: { undoStartedAt: new Date(), undoneAt: null, undoneById: user.id } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_UNDO_STARTED', entity: 'GoogleContactsRun', entityId: runId, metadata: { changes: left } });
    this.pending = this.processUndo(runId, user);
    return { id: runId, undoing: left };
  }

  private async processUndo(runId: string, user: AuthUser) {
    const tally = { undone: 0, kept: 0, failed: 0 };
    const mark = (id: string, status: 'UNDONE' | 'KEPT' | 'UNDO_FAILED', detail: string | null) =>
      this.prisma.googleContactsChange.update({ where: { id }, data: { status, detail, undoneAt: status === 'UNDONE' ? new Date() : null } });
    let stopped: string | null = null;
    try {
      const { token } = await this.contacts.accessToken();
      const api = this.client.get();
      const rows = await this.prisma.googleContactsChange.findMany({ where: { runId, status: { in: ['DONE', 'UNDO_FAILED'] } }, orderBy: { createdAt: 'desc' } });
      for (const ch of rows) {
        try {
          const c = await api.getContact(token, ch.resourceName);
          if (!c) { tally.kept++; await mark(ch.id, 'KEPT', 'No longer in Google.'); continue; }
          if (ch.kind === 'CREATED') {
            if (c.etag !== ch.etagAfter) { tally.kept++; await mark(ch.id, 'KEPT', `Changed in Google since it was saved (now "${displayNameOf(c) || 'no name'}"): not deleted.`); continue; }
            await this.pace(1);
            await api.deleteContact(token, ch.resourceName);
          } else {
            if (displayNameOf(c) !== ch.newName) { tally.kept++; await mark(ch.id, 'KEPT', `Renamed in Google since (now "${displayNameOf(c) || 'no name'}"): left as it is.`); continue; }
            await this.pace(1);
            await api.updateContact(token, ch.resourceName, c.etag, {
              names: writableNames((ch.previousNames as GooglePerson['names'] | null) ?? []),
              clientData: c.clientData.filter((d) => d.key !== CLIENT_DATA_KEY),
            });
          }
          tally.undone++;
          await mark(ch.id, 'UNDONE', null);
        } catch (e) {
          if (e instanceof PeopleApiError && e.reconnect) throw e;
          if (stale(e)) { tally.kept++; await mark(ch.id, 'KEPT', 'Changed in Google while undoing: left as it is.'); continue; }
          if (gone(e)) { tally.kept++; await mark(ch.id, 'KEPT', 'No longer in Google.'); continue; }
          tally.failed++;
          await mark(ch.id, 'UNDO_FAILED', words(e));
        }
      }
    } catch (e) {
      stopped = e instanceof PeopleApiError && e.reconnect ? RECONNECT : words(e);
      if (e instanceof PeopleApiError && e.reconnect) await this.contacts.markReconnect(stopped);
      this.logger.warn(`Google Contacts undo of ${runId} stopped: ${(e as Error).message}`);
    }
    const run = await this.prisma.googleContactsRun.findUniqueOrThrow({ where: { id: runId }, select: { counts: true } });
    const left = await this.prisma.googleContactsChange.count({ where: { runId, status: { in: ['DONE', 'UNDO_FAILED'] } } });
    await this.prisma.googleContactsRun.update({ where: { id: runId }, data: {
      undoStartedAt: null, undoneAt: left === 0 ? new Date() : null,
      counts: { ...(run.counts as object | null), undo: { ...tally, left, ...(stopped && { stopped }) } } as Prisma.InputJsonValue,
    } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_UNDONE', entity: 'GoogleContactsRun', entityId: runId, metadata: { ...tally, left } });
  }

  // ── Not saved (the owner's skips) ──────────────────────────────────────────────────────────────────────────────

  async skips(q: { page?: number; limit?: number; search?: string }) {
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const s = q.search?.trim();
    const where: Prisma.GoogleContactsSkipWhereInput = s ? { OR: [{ fullName: { contains: s, mode: 'insensitive' } }, { schoolName: { contains: s, mode: 'insensitive' } }, { phone: { contains: s.replace(/\s+/g, '') } }] } : {};
    const [total, rows] = await Promise.all([
      this.prisma.googleContactsSkip.count({ where }),
      this.prisma.googleContactsSkip.findMany({ where, orderBy: [{ schoolName: 'asc' }, { fullName: 'asc' }], skip: (page - 1) * limit, take: limit,
        select: { id: true, schoolName: true, label: true, fullName: true, phone: true, createdAt: true } }),
    ]);
    return paginated(rows, total, page, limit);
  }

  async removeSkip(id: string, user: AuthUser) {
    const row = await this.prisma.googleContactsSkip.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Not found.');
    await this.prisma.googleContactsSkip.delete({ where: { id } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_SKIP_REMOVED', entity: 'GoogleContactsSkip', entityId: id, metadata: { schoolName: row.schoolName, label: row.label } });
    return { removed: true };
  }

  // ── Automatic saving ───────────────────────────────────────────────────────────────────────────────────────────

  async setAutoSync(on: boolean, user: AuthUser) {
    const c = await this.prisma.googleContactsConnection.findUnique({ where: { id: 'default' }, select: { status: true } });
    if (on) {
      if (c?.status !== 'CONNECTED') throw new AppError(HttpStatus.CONFLICT, 'GOOGLE_CONTACTS_NOT_CONNECTED', 'Connect the Google account first.');
      const applied = await this.prisma.googleContactsRun.findFirst({ where: { kind: 'APPLY', status: 'SUCCEEDED' }, select: { id: true } });
      if (!applied) throw new AppError(HttpStatus.CONFLICT, 'APPLY_FIRST', 'Save the contacts once yourself (dry run, then apply) before switching on automatic saving.');
    }
    await this.prisma.googleContactsConnection.update({ where: { id: 'default' }, data: { autoSync: on } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: on ? 'GOOGLE_CONTACTS_AUTO_SYNC_ON' : 'GOOGLE_CONTACTS_AUTO_SYNC_OFF', entity: 'GoogleContactsConnection', entityId: 'default' });
    return this.contacts.status();
  }

  @Interval('google-contacts-auto', AUTO_EVERY_MS)
  async tick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.ticking || !contactsEnabled(this.config)) return;
    this.ticking = true;
    try {
      await this.autoSyncIfDue();
    } catch (e) {
      this.logger.warn(`Google Contacts automatic saving failed: ${(e as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  /** One automatic run when it is switched on and a registration changed since the last one (or a day passed). */
  async autoSyncIfDue(): Promise<string | null> {
    const c = await this.prisma.googleContactsConnection.findUnique({ where: { id: 'default' }, select: { status: true, autoSync: true, lastAutoSyncAt: true, googleAccountEmail: true } });
    if (!c?.autoSync || c.status !== 'CONNECTED' || !c.googleAccountEmail) return null;
    const last = c.lastAutoSyncAt;
    const due = !last || last.getTime() < Date.now() - AUTO_DAILY_MS
      || (await this.prisma.competitionRegistration.count({ where: { updatedAt: { gt: last } } })) > 0
      || (await this.prisma.googleContactsSkip.count({ where: { createdAt: { gt: last } } })) > 0;
    if (!due || !(await this.contacts.assertIdle(true))) return null;
    const startedAt = new Date();
    const run = await this.prisma.googleContactsRun.create({ data: { kind: 'AUTO', googleAccountEmail: c.googleAccountEmail }, select: { id: true } });
    await this.prisma.googleContactsConnection.update({ where: { id: 'default' }, data: { lastAutoSyncAt: startedAt } });
    this.pending = this.processAuto(run.id);
    await this.pending;
    return run.id;
  }

  private async processAuto(runId: string) {
    try {
      const regs = await this.contacts.sources();
      const { token } = await this.contacts.accessToken();
      const contacts = await this.contacts.readContacts(token);
      const { proposals, counts } = propose(regs, contacts, await this.contacts.skipSet());
      const todo = proposals.filter(autoApplicable);
      if (todo.length) {
        await this.prisma.googleContactsProposal.createMany({ data: todo.map((p) => this.contacts.row(runId, p)) });
      }
      const rows = await this.prisma.googleContactsProposal.findMany({ where: { runId }, orderBy: [{ schoolName: 'asc' }, { label: 'asc' }, { fullName: 'asc' }] });
      const tally = await this.carryOut(runId, rows, (p) => p.action as 'CREATE' | 'RENAME');
      if (tally) {
        const waiting = counts.review + counts.rename + counts.create - todo.length;
        await this.prisma.googleContactsRun.update({ where: { id: runId }, data: { counts: { ...tally, waitingForYou: waiting, alreadyCorrect: counts.alreadyCorrect } as unknown as Prisma.InputJsonValue } });
        await this.audit.log({ action: 'GOOGLE_CONTACTS_AUTO_SYNC', entity: 'GoogleContactsRun', entityId: runId, metadata: { ...tally, waitingForYou: waiting } });
      }
      // Automatic runs that changed nothing: only the latest few are kept.
      const quiet = await this.prisma.googleContactsRun.findMany({ where: { kind: 'AUTO', status: { not: 'RUNNING' }, changes: { none: {} } }, orderBy: { startedAt: 'desc' }, skip: KEEP_QUIET_AUTO_RUNS, select: { id: true } });
      if (quiet.length) await this.prisma.googleContactsRun.deleteMany({ where: { id: { in: quiet.map((r) => r.id) } } });
    } catch (e) {
      let message = words(e);
      if (e instanceof PeopleApiError && e.reconnect) { message = RECONNECT; await this.contacts.markReconnect(message); }
      await this.prisma.googleContactsRun.update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), error: message } }).catch(() => undefined);
    }
  }
}
