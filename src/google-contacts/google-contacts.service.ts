/**
 * Google Contacts sync (owner 2026-12-14), PR 1: the connection to the owner's Google Workspace account and the DRY RUN.
 *
 *  - Connect: OAuth 2.0 authorization code with PKCE, started by a Super Administrator. Google returns to the backend
 *    (GET /api/v1/google-contacts/oauth/callback), which checks the one-time state, that the account is exactly
 *    GOOGLE_CONTACTS_ACCOUNT and that the contacts scope was granted, then stores the refresh token ENCRYPTED. Tokens are
 *    never sent to the website, logged or returned. Any other account is refused and its authorisation revoked.
 *  - Dry run: reads each school's latest registration and the account's contacts, and records what WOULD happen (create,
 *    rename, nothing, review, skip) with the report's counts. It writes nothing to Google. Applying comes in PR 2.
 */
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service.js';
import { schoolKeyOf } from '../competitions/registration.rules.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { paginated } from '../common/pagination.js';
import { OFFICIAL_SITE_URL, emailSiteUrl } from '../email/email-brand.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toCsv } from '../reports/csv.js';
import { GoogleContactsClient } from './google-contacts.client.js';
import { CONTACTS_SCOPE, OAUTH_SCOPES, accountDomain, contactsEnabled, contactsSettings, missingSettings } from './google-contacts.config.js';
import { propose, skipKey, type Proposal, type RegistrationInput } from './google-contacts.rules.js';
import { PeopleApiError, type GooglePerson } from './people-api.js';
import { decryptSecret, encryptSecret, randomToken, sha256b64url, sha256hex } from './token-crypto.js';

const CONNECTION_ID = 'default';
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const STATE_TTL_MS = 10 * 60_000;
/** A run still "running" after this long was interrupted (a restart): it is closed as failed. */
const KEEP_RUNS = 5;
const MAX_PAGES = 100;

export const CALLBACK_ERRORS = ['DISABLED', 'NOT_CONFIGURED', 'STATE_INVALID', 'DENIED', 'WRONG_ACCOUNT', 'SCOPE_MISSING', 'NO_REFRESH_TOKEN', 'GOOGLE_ERROR'] as const;
type CallbackError = (typeof CALLBACK_ERRORS)[number];

export interface ProposalsQuery { action?: 'CREATE' | 'RENAME' | 'NONE' | 'REVIEW' | 'SKIP'; search?: string; page?: number; limit?: number; result?: 'DONE' | 'CHANGED' | 'FAILED' }

@Injectable()
export class GoogleContactsService {
  private readonly logger = new Logger(GoogleContactsService.name);
  /** When this server started: a run still RUNNING from before it was interrupted by a restart. */
  private readonly startedAt = new Date();
  private access: { token: string; expiresAt: number; forToken: string } | null = null;
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly client: GoogleContactsClient,
    private readonly audit: AuditService,
  ) {}

  /** For the tests: wait for the dry run started in the background. */
  idle(): Promise<void> { return this.pending; }

  // ── Status ─────────────────────────────────────────────────────────────────────────────────────────────────────

  async status() {
    await this.closeInterrupted();
    const missing = missingSettings(this.config);
    const runSelect = { id: true, kind: true, status: true, startedAt: true, finishedAt: true, counts: true, error: true, sourceRunId: true, undoStartedAt: true, undoneAt: true } as const;
    const [c, latest, running, latestApply, latestAuto, everApplied] = await Promise.all([
      this.prisma.googleContactsConnection.findUnique({ where: { id: CONNECTION_ID }, select: { status: true, googleAccountEmail: true, connectedAt: true, lastError: true, autoSync: true, lastAutoSyncAt: true, connectedBy: { select: { firstName: true, lastName: true } } } }),
      this.prisma.googleContactsRun.findFirst({ where: { kind: 'DRY_RUN', status: 'SUCCEEDED' }, orderBy: { startedAt: 'desc' }, select: { id: true, startedAt: true, finishedAt: true, counts: true } }),
      this.prisma.googleContactsRun.findFirst({ where: { OR: [{ status: 'RUNNING' }, { undoStartedAt: { not: null }, undoneAt: null }] }, orderBy: { startedAt: 'desc' }, select: { id: true, kind: true, startedAt: true, undoStartedAt: true, counts: true } }),
      this.prisma.googleContactsRun.findFirst({ where: { kind: 'APPLY' }, orderBy: { startedAt: 'desc' }, select: runSelect }),
      this.prisma.googleContactsRun.findFirst({ where: { kind: 'AUTO' }, orderBy: { startedAt: 'desc' }, select: runSelect }),
      this.prisma.googleContactsRun.count({ where: { kind: 'APPLY', status: 'SUCCEEDED' } }),
    ]);
    return {
      configured: missing.length === 0, missingSettings: missing,
      expectedAccount: String(this.config.get('GOOGLE_CONTACTS_ACCOUNT') ?? '').trim().toLowerCase() || null,
      connection: {
        status: c?.status ?? 'NOT_CONNECTED', account: c?.status === 'CONNECTED' ? c.googleAccountEmail : null, connectedAt: c?.status === 'CONNECTED' ? c.connectedAt : null,
        connectedBy: c?.status === 'CONNECTED' && c.connectedBy ? `${c.connectedBy.firstName} ${c.connectedBy.lastName}`.trim() : null, lastError: c?.lastError ?? null,
      },
      latestDryRun: latest, running: running ? { ...running, undoing: running.undoStartedAt !== null } : null,
      // PR 2: applying, undoing and automatic saving.
      latestApply, latestAuto,
      autoSync: { on: c?.autoSync ?? false, lastAt: c?.lastAutoSyncAt ?? null, canSwitchOn: everApplied > 0 && c?.status === 'CONNECTED' },
    };
  }

  // ── Connecting ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** The Google consent page for this Super Administrator (a one-time state and a PKCE verifier, 10 minutes). */
  async startConnect(user: AuthUser) {
    const s = contactsSettings(this.config);
    const state = randomToken();
    const verifier = randomToken(48);
    const pending = { pendingStateHash: sha256hex(state), pendingVerifierEncrypted: encryptSecret(verifier, s.tokenKey), pendingById: user.id, pendingExpiresAt: new Date(Date.now() + STATE_TTL_MS) };
    await this.prisma.googleContactsConnection.upsert({ where: { id: CONNECTION_ID }, create: { id: CONNECTION_ID, ...pending }, update: pending });
    const params = new URLSearchParams({
      client_id: s.clientId, redirect_uri: s.redirectUri, response_type: 'code', scope: OAUTH_SCOPES.join(' '),
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state,
      code_challenge: sha256b64url(verifier), code_challenge_method: 'S256', login_hint: s.account, hd: accountDomain(s.account),
    });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_CONNECT_STARTED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID, metadata: { account: s.account } });
    return { url: `${AUTHORIZE_URL}?${params}` };
  }

  private page(query: string): string {
    const site = emailSiteUrl(String(this.config.get('APP_URL') ?? '')) ?? OFFICIAL_SITE_URL;
    return `${site}/admin/google-contacts?${query}`;
  }

  private async refuse(code: CallbackError, lastError: string, actorId: string | null, revoke?: string): Promise<string> {
    if (revoke) await this.client.get().revoke(revoke).catch(() => undefined);
    await this.prisma.googleContactsConnection.updateMany({ where: { id: CONNECTION_ID }, data: { lastError } });
    await this.audit.log({ actorId, action: 'GOOGLE_CONTACTS_CONNECT_REFUSED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID, metadata: { reason: code } });
    return this.page(`error=${code}`);
  }

  /** Google's return (public: the browser carries no LMS token). Always a website address to go back to, never an error page. */
  async callback(q: { code?: string; state?: string; error?: string }): Promise<string> {
    if (!contactsEnabled(this.config)) return this.page('error=DISABLED');
    if (missingSettings(this.config).length) return this.page('error=NOT_CONFIGURED');
    const s = contactsSettings(this.config);
    if (!q.state) return this.page('error=STATE_INVALID');
    const row = await this.prisma.googleContactsConnection.findUnique({ where: { pendingStateHash: sha256hex(q.state) } });
    if (!row || !row.pendingExpiresAt || row.pendingExpiresAt.getTime() < Date.now() || !row.pendingVerifierEncrypted) return this.page('error=STATE_INVALID');
    const actorId = row.pendingById;
    // One time only, whatever happens next.
    await this.prisma.googleContactsConnection.update({ where: { id: CONNECTION_ID }, data: { pendingStateHash: null, pendingVerifierEncrypted: null, pendingById: null, pendingExpiresAt: null } });
    if (q.error) return this.refuse('DENIED', 'The connection was not allowed on Google\'s page.', actorId);
    if (!q.code) return this.page('error=STATE_INVALID');
    try {
      const api = this.client.get();
      const tokens = await api.exchangeCode(q.code, decryptSecret(row.pendingVerifierEncrypted, s.tokenKey), s.redirectUri);
      const revoke = tokens.refreshToken ?? tokens.accessToken;
      const account = await api.account(tokens.accessToken);
      if (account.email !== s.account || !account.emailVerified) {
        return this.refuse('WRONG_ACCOUNT', `Google signed in as ${account.email}; only ${s.account} can be connected. Nothing was kept.`, actorId, revoke);
      }
      if (!tokens.scope.split(/\s+/).includes(CONTACTS_SCOPE)) {
        return this.refuse('SCOPE_MISSING', 'Google did not give access to the contacts (the box was not ticked). Connect again and allow it.', actorId, revoke);
      }
      if (!tokens.refreshToken) {
        return this.refuse('NO_REFRESH_TOKEN', 'Google did not give a lasting authorisation. Connect again.', actorId, revoke);
      }
      await this.prisma.googleContactsConnection.update({
        where: { id: CONNECTION_ID },
        data: {
          status: 'CONNECTED', googleAccountEmail: account.email, googleAccountId: account.sub, scopes: tokens.scope,
          refreshTokenEncrypted: encryptSecret(tokens.refreshToken, s.tokenKey), connectedById: actorId, connectedAt: new Date(), lastError: null,
        },
      });
      this.access = { token: tokens.accessToken, expiresAt: Date.now() + (tokens.expiresIn - 60) * 1000, forToken: sha256hex(tokens.refreshToken) };
      await this.audit.log({ actorId, action: 'GOOGLE_CONTACTS_CONNECTED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID, metadata: { account: account.email } });
      return this.page('connected=1');
    } catch (e) {
      const message = e instanceof PeopleApiError || e instanceof AppError ? e.message : 'Google could not be reached.';
      this.logger.warn(`Google Contacts connection failed: ${message}`);
      return this.refuse('GOOGLE_ERROR', message, actorId);
    }
  }

  /** Disconnect: the authorisation is revoked at Google and deleted here. */
  async disconnect(user: AuthUser) {
    const row = await this.prisma.googleContactsConnection.findUnique({ where: { id: CONNECTION_ID } });
    if (row?.refreshTokenEncrypted) {
      try {
        const s = contactsSettings(this.config);
        await this.client.get().revoke(decryptSecret(row.refreshTokenEncrypted, s.tokenKey));
      } catch (e) {
        this.logger.warn(`Google Contacts: revoking at Google failed (${(e as Error).message}); the stored authorisation is deleted anyway.`);
      }
    }
    await this.prisma.googleContactsConnection.updateMany({
      where: { id: CONNECTION_ID },
      data: { status: 'NOT_CONNECTED', refreshTokenEncrypted: null, scopes: null, googleAccountId: null, googleAccountEmail: null, connectedById: null, connectedAt: null, lastError: null },
    });
    this.access = null;
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_DISCONNECTED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID, metadata: { account: row?.googleAccountEmail ?? null } });
    return this.status();
  }

  /** A valid access token (kept in memory only), refreshed from the stored authorisation when needed. */
  async accessToken(): Promise<{ token: string; account: string }> {
    const row = await this.prisma.googleContactsConnection.findUnique({ where: { id: CONNECTION_ID } });
    if (!row || row.status !== 'CONNECTED' || !row.refreshTokenEncrypted || !row.googleAccountEmail) {
      throw new AppError(HttpStatus.CONFLICT, row?.status === 'NEEDS_RECONNECT' ? 'GOOGLE_RECONNECT_NEEDED' : 'GOOGLE_CONTACTS_NOT_CONNECTED',
        row?.status === 'NEEDS_RECONNECT' ? 'Google no longer accepts the connection. Connect the account again.' : 'Connect the Google account first.');
    }
    const s = contactsSettings(this.config);
    const refresh = decryptSecret(row.refreshTokenEncrypted, s.tokenKey);
    const forToken = sha256hex(refresh);
    if (this.access && this.access.forToken === forToken && this.access.expiresAt > Date.now()) return { token: this.access.token, account: row.googleAccountEmail };
    try {
      const t = await this.client.get().refresh(refresh);
      this.access = { token: t.accessToken, expiresAt: Date.now() + (t.expiresIn - 60) * 1000, forToken };
      return { token: t.accessToken, account: row.googleAccountEmail };
    } catch (e) {
      if (e instanceof PeopleApiError && e.reconnect) {
        await this.prisma.googleContactsConnection.update({ where: { id: CONNECTION_ID }, data: { status: 'NEEDS_RECONNECT', lastError: 'Google no longer accepts the stored authorisation (revoked or expired). Connect the account again.' } });
        await this.audit.log({ action: 'GOOGLE_CONTACTS_RECONNECT_NEEDED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID });
        throw new AppError(HttpStatus.CONFLICT, 'GOOGLE_RECONNECT_NEEDED', 'Google no longer accepts the connection. Connect the account again.');
      }
      throw e;
    }
  }

  // ── Dry run ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One run at a time (dry run, apply, automatic saving, undo). A run or an undo left "running" by a restart is closed
   * as failed. `quiet`: return false instead of refusing (automatic saving).
   */
  async assertIdle(quiet = false): Promise<boolean> {
    await this.closeInterrupted();
    const running = await this.prisma.googleContactsRun.findFirst({ where: { status: 'RUNNING' } });
    if (running) {
      if (quiet) return false;
      throw new AppError(HttpStatus.CONFLICT, 'RUN_IN_PROGRESS', 'A run is already in progress. Wait for it to finish.');
    }
    const undoing = await this.prisma.googleContactsRun.findFirst({ where: { undoStartedAt: { not: null }, undoneAt: null } });
    if (undoing) {
      if (quiet) return false;
      throw new AppError(HttpStatus.CONFLICT, 'RUN_IN_PROGRESS', 'An undo is in progress. Wait for it to finish.');
    }
    return true;
  }

  /**
   * A run or an undo this server is not carrying out (started before this server started) was interrupted by a
   * restart; a long save (2,400 contacts take about 50 minutes) is never cut short: close it, so the page does not wait for it forever (owner 2026-12-25:
   * a save stopped when the server restarted and the page kept showing "Running…"). What it already saved stays saved
   * and is recognised by the next dry run (the contacts carry this LMS's key), so nothing is duplicated.
   */
  async closeInterrupted(): Promise<void> {
    const before = this.startedAt; // only one server runs the jobs: anything older than it was interrupted
    await this.prisma.googleContactsRun.updateMany({
      where: { status: 'RUNNING', startedAt: { lt: before } },
      data: { status: 'FAILED', finishedAt: new Date(), error: 'Interrupted (the server restarted). What was already saved stays saved: run a new dry run and save again to finish.' },
    });
    await this.prisma.googleContactsRun.updateMany({ where: { undoStartedAt: { lt: before }, undoneAt: null }, data: { undoStartedAt: null } });
  }

  /** Start a dry run in the background (one at a time); its progress is the run's status. */
  async startDryRun(user: AuthUser) {
    const { account } = await this.accessToken();   // connected, and Google still accepts it
    await this.assertIdle();
    const run = await this.prisma.googleContactsRun.create({ data: { kind: 'DRY_RUN', googleAccountEmail: account, startedById: user.id }, select: { id: true, kind: true, status: true, startedAt: true } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_DRY_RUN_STARTED', entity: 'GoogleContactsRun', entityId: run.id });
    this.pending = this.processDryRun(run.id, user);
    return run;
  }

  /**
   * Everyone to save, by school: each school's latest registration (not rejected or withdrawn) plus the school's active
   * LMS Teacher accounts with a phone number (owner 2026-12-25). A school with LMS teachers but no registration is added
   * with its directory name.
   */
  async sources(): Promise<RegistrationInput[]> {
    const regs = await this.latestRegistrations();
    const bySchool = new Map(regs.map((r) => [r.schoolKey, r]));
    const rows = await this.prisma.teacherSchoolAssignment.findMany({
      where: { isActive: true, teacher: { role: 'TEACHER', accountStatus: 'ACTIVE', phone: { not: null } } },
      orderBy: [{ schoolId: 'asc' }, { createdAt: 'asc' }],
      select: { school: { select: { id: true, name: true } }, teacher: { select: { firstName: true, lastName: true, phone: true } } },
    });
    const empty = { firstName: '', lastName: '', phone: '' };
    for (const { school, teacher } of rows) {
      if (!teacher.phone?.trim()) continue;
      const key = schoolKeyOf({ schoolId: school.id });
      let reg = bySchool.get(key);
      if (!reg) {
        reg = { registrationId: null, schoolKey: key, schoolName: school.name, headTeacher: empty, contact: { ...empty, role: '' }, coordinator: empty, teachers: [] };
        bySchool.set(key, reg);
        regs.push(reg);
      }
      (reg.teachers ??= []).push({ firstName: teacher.firstName, lastName: teacher.lastName, phone: teacher.phone });
    }
    return regs;
  }

  /** Each school's latest registration that was not rejected or withdrawn. */
  async latestRegistrations(): Promise<RegistrationInput[]> {
    const rows = await this.prisma.competitionRegistration.findMany({
      where: { status: { notIn: ['REJECTED', 'WITHDRAWN'] } },
      orderBy: [{ schoolKey: 'asc' }, { submittedAt: 'desc' }, { createdAt: 'desc' }],
      distinct: ['schoolKey'],
      select: {
        id: true, schoolKey: true, schoolName: true,
        headTeacherFirstName: true, headTeacherLastName: true, headTeacherPhone: true,
        contactFirstName: true, contactLastName: true, contactPhone: true, contactRole: true,
        coordinatorFirstName: true, coordinatorLastName: true, coordinatorPhone: true,
      },
    });
    return rows.map((r) => ({
      registrationId: r.id, schoolKey: r.schoolKey, schoolName: r.schoolName,
      headTeacher: { firstName: r.headTeacherFirstName, lastName: r.headTeacherLastName, phone: r.headTeacherPhone },
      contact: { firstName: r.contactFirstName, lastName: r.contactLastName, phone: r.contactPhone, role: r.contactRole },
      coordinator: { firstName: r.coordinatorFirstName, lastName: r.coordinatorLastName, phone: r.coordinatorPhone },
    }));
  }

  private async processDryRun(runId: string, user: AuthUser): Promise<void> {
    try {
      const regs = await this.sources();
      const { token } = await this.accessToken();
      const contacts = await this.readContacts(token);
      const { proposals, counts } = propose(regs, contacts, await this.skipSet());
      await this.prisma.$transaction(async (tx) => {
        for (let i = 0; i < proposals.length; i += 500) {
          await tx.googleContactsProposal.createMany({ data: proposals.slice(i, i + 500).map((p) => this.row(runId, p)) });
        }
        await tx.googleContactsRun.update({ where: { id: runId }, data: { status: 'SUCCEEDED', finishedAt: new Date(), counts: counts as unknown as Prisma.InputJsonValue } });
      }, { timeout: 120_000 });
      // Older dry runs (an apply keeps its own record of what it changed, GoogleContactsChange).
      const old = await this.prisma.googleContactsRun.findMany({ where: { kind: 'DRY_RUN', status: { not: 'RUNNING' } }, orderBy: { startedAt: 'desc' }, skip: KEEP_RUNS, select: { id: true } });
      if (old.length) await this.prisma.googleContactsRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
      await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_CONTACTS_DRY_RUN', entity: 'GoogleContactsRun', entityId: runId, metadata: { ...counts } });
    } catch (e) {
      let message = e instanceof AppError || e instanceof PeopleApiError ? e.message : 'The dry run stopped on an unexpected error.';
      if (e instanceof PeopleApiError && e.reconnect) {
        // Google withdrew the authorisation during the run: say so on the connection, not only on this run.
        this.access = null;
        message = 'Google no longer accepts the connection. Connect the account again, then run the dry run again.';
        await this.prisma.googleContactsConnection.updateMany({ where: { id: CONNECTION_ID }, data: { status: 'NEEDS_RECONNECT', lastError: message } });
        await this.audit.log({ action: 'GOOGLE_CONTACTS_RECONNECT_NEEDED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID });
      }
      this.logger.warn(`Google Contacts dry run ${runId} failed: ${(e as Error).message}`);
      await this.prisma.googleContactsRun.update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), error: message } }).catch(() => undefined);
    }
  }

  /** Every contact of the account (pages of 1,000). */
  async readContacts(token: string): Promise<GooglePerson[]> {
    const contacts: GooglePerson[] = [];
    let pageToken: string | undefined;
    let pages = 0;
    do {
      const page = await this.client.get().listContacts(token, pageToken);
      contacts.push(...page.people);
      pageToken = page.nextPageToken;
      if (++pages > MAX_PAGES) throw new AppError(HttpStatus.BAD_GATEWAY, 'TOO_MANY_CONTACTS', `More than ${MAX_PAGES * 1000} contacts: the run stopped.`);
    } while (pageToken);
    return contacts;
  }

  /** The people the owner chose not to save. */
  async skipSet(): Promise<Set<string>> {
    const rows = await this.prisma.googleContactsSkip.findMany({ select: { phone: true, schoolKey: true, label: true, fullName: true } });
    return new Set(rows.map(skipKey));
  }

  /** Google withdrew the authorisation during a run: say so on the connection, not only on the run. */
  async markReconnect(message: string): Promise<void> {
    this.access = null;
    await this.prisma.googleContactsConnection.updateMany({ where: { id: CONNECTION_ID }, data: { status: 'NEEDS_RECONNECT', lastError: message } });
    await this.audit.log({ action: 'GOOGLE_CONTACTS_RECONNECT_NEEDED', entity: 'GoogleContactsConnection', entityId: CONNECTION_ID });
  }

  row(runId: string, p: Proposal): Prisma.GoogleContactsProposalCreateManyInput {
    return {
      runId, schoolKey: p.schoolKey, schoolName: p.schoolName, registrationId: p.registrationId, label: p.label, fullName: p.fullName, phone: p.phone,
      sources: p.sources, targetName: p.targetName, action: p.action, reason: p.reason, detail: p.detail,
      googleResourceName: p.googleResourceName, googleCurrentName: p.googleCurrentName,
    };
  }

  // ── Runs and proposals ─────────────────────────────────────────────────────────────────────────────────────────

  async runs(q: { page?: number; limit?: number }) {
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(50, Math.max(1, q.limit ?? 10));
    const [total, rows] = await Promise.all([
      this.prisma.googleContactsRun.count(),
      this.prisma.googleContactsRun.findMany({
        orderBy: { startedAt: 'desc' }, skip: (page - 1) * limit, take: limit,
        select: { id: true, kind: true, status: true, googleAccountEmail: true, startedAt: true, finishedAt: true, counts: true, error: true, sourceRunId: true, undoStartedAt: true, undoneAt: true, startedBy: { select: { firstName: true, lastName: true } } },
      }),
    ]);
    return paginated(rows.map(({ startedBy, ...r }) => ({ ...r, startedBy: startedBy ? `${startedBy.firstName} ${startedBy.lastName}`.trim() : null })), total, page, limit);
  }

  async run(id: string) {
    const r = await this.prisma.googleContactsRun.findUnique({
      where: { id },
      select: {
        id: true, kind: true, status: true, googleAccountEmail: true, startedAt: true, finishedAt: true, counts: true, error: true, sourceRunId: true, undoStartedAt: true, undoneAt: true,
        startedBy: { select: { firstName: true, lastName: true } }, applyRuns: { select: { id: true, status: true, startedAt: true }, orderBy: { startedAt: 'desc' }, take: 1 },
      },
    });
    if (!r) throw new NotFoundException('Run not found.');
    const { startedBy, applyRuns, ...rest } = r;
    return { ...rest, startedBy: startedBy ? `${startedBy.firstName} ${startedBy.lastName}`.trim() : null, appliedBy: applyRuns[0] ?? null };
  }

  private proposalsWhere(runId: string, q: ProposalsQuery): Prisma.GoogleContactsProposalWhereInput {
    const search = q.search?.trim();
    return {
      runId, ...(q.action && { action: q.action }), ...(q.result && { result: q.result }),
      ...(search && { OR: [
        { fullName: { contains: search, mode: 'insensitive' } }, { schoolName: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search.replace(/\s+/g, '') } }, { googleCurrentName: { contains: search, mode: 'insensitive' } },
      ] }),
    };
  }

  async proposals(runId: string, q: ProposalsQuery) {
    await this.run(runId);
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const where = this.proposalsWhere(runId, q);
    const [total, rows] = await Promise.all([
      this.prisma.googleContactsProposal.count({ where }),
      this.prisma.googleContactsProposal.findMany({
        where, orderBy: [{ schoolName: 'asc' }, { label: 'asc' }, { fullName: 'asc' }], skip: (page - 1) * limit, take: limit,
        select: {
          id: true, schoolKey: true, schoolName: true, registrationId: true, label: true, fullName: true, phone: true, sources: true, targetName: true, action: true, reason: true, detail: true,
          googleCurrentName: true, googleResourceName: true, choice: true, result: true, resultDetail: true,
        },
      }),
    ]);
    // PR 2: whether "rename your contact" is possible (one contact in Google), never Google's id itself.
    return paginated(rows.map(({ googleResourceName, ...r }) => ({ ...r, canRename: googleResourceName !== null })), total, page, limit);
  }

  /** The whole proposal as a spreadsheet (Super Administrators; names and numbers). */
  async proposalsCsv(runId: string, q: ProposalsQuery): Promise<{ filename: string; csv: string }> {
    const run = await this.run(runId);
    const rows = await this.prisma.googleContactsProposal.findMany({ where: this.proposalsWhere(runId, q), orderBy: [{ schoolName: 'asc' }, { label: 'asc' }, { fullName: 'asc' }] });
    const csv = toCsv(
      ['School', 'Role', 'Name', 'Phone', 'Sections', 'Contact name (proposed)', 'Action', 'Reason', 'Details', 'Current name in Google', 'Your choice', 'Result', 'Result details'],
      rows.map((r) => [r.schoolName, r.label, r.fullName, r.phone, r.sources.join(' + '), r.targetName, r.action, r.reason, r.detail, r.googleCurrentName, r.choice, r.result, r.resultDetail]),
    );
    return { filename: `google-contacts-dry-run-${run.startedAt.toISOString().slice(0, 10)}.csv`, csv };
  }
}
