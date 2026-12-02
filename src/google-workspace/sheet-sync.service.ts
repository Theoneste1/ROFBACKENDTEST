/**
 * Spreadsheet → LMS synchronisation (stage 3), and LMS → spreadsheet for what changed in the LMS.
 *
 * The backend READS THE SPREADSHEET ITSELF (Sheets API); a change notice only says "look now" and carries nothing
 * that is trusted. Each run, for one spreadsheet, under a lease (one run at a time, across instances):
 *   1. read every row; match rows by the hidden row id (TestSubmission.id) — never by row number, so sorting,
 *      filtering, moving and pasting rows change nothing;
 *   2. for every cell compare the row's baseline, the sheet and the LMS (sync-rules.ts decide());
 *   3. a spreadsheet edit is handled by its column group: CAMP and REMARKS are applied (camp selection version-checked),
 *      KEY / PROTECTED columns and switched-off groups are reverted, invalid values refused and reverted, an edit in a
 *      column both sides changed is a CONFLICT (the LMS value is kept and the cell marked); MARKS (stage 4) and IDENTITY
 *      (stage 5) are not accepted from a spreadsheet yet and are reverted with an explanation;
 *   4. what the LMS changed is written to the sheet; deleted rows are restored (never "delete the student");
 *      new LMS rows (late submissions) are appended;
 *   5. every edit is a GoogleSyncChange (idempotency key: sheet, row, column, baseline, value — the same edit seen
 *      twice is recorded once), every run a GoogleSyncRun.
 *
 * Detection: the Drive change list every minute (dirty spreadsheets), the optional Apps Script notice (at once), and a
 * full reconciliation of every active spreadsheet every 30 minutes (catches anything missed). A failed run keeps the
 * spreadsheet dirty and is retried with exponential backoff; a failed edit (e.g. the database was unavailable) is
 * retried on the next run (same idempotency key, attempts counted).
 *
 * Editor identity: Google reports the editor reliably only for accounts of the ROF Workspace domain. An edit is
 * attributed to a person only when exactly one such editor was reported since the last run; otherwise it is recorded
 * as made by an unverified Google Sheets editor — never attributed to someone who may not have made it.
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MarksReportAccessService } from '../marks-reports/marks-report-access.service.js';
import { CampSelectionService, type CampChange } from './camp-selection.service.js';
import { StudentChangeService } from './student-change.service.js';
import { GoogleApiError, type CellValue } from './google-api.js';
import { GoogleClient } from './google-client.js';
import { googleWorkspaceEnabled, realDataGateOpen, verifiedEditorDomain } from './google-config.js';
import { CAMP_LABEL, TAB_TITLE, cellText, columnLetter, isFormula, parseCamp, parseMark, type CampStatus, type SheetColumn } from './sheet-layout.js';
import { SheetWriterService, VOLATILE, nowLabel, sanitiseError } from './sheet-writer.service.js';
import { decide, idempotencyKey, norm } from './sync-rules.js';

const LEASE_MS = 5 * 60_000;
export const MAX_CHANGE_ATTEMPTS = 5;
const UNVERIFIED = 'Google Sheets editor (identity not verified)';
const retryDelay = (failures: number) => Math.min(30, 2 ** Math.max(0, failures - 1)) * 60_000;

type Outcome = 'APPLIED' | 'PROPOSED' | 'REJECTED' | 'REVERTED' | 'CONFLICT' | 'FAILED';
export interface Editor { verified: boolean; email: string | null; label: string }
export interface SyncSummary {
  runId: string; status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED'; rowsRead: number; changesSeen: number;
  applied: number; proposed: number; rejected: number; conflicts: number; failed: number; lmsUpdates: number; error?: string | null;
}

interface RowPlan {
  submissionId: string;
  studentId: string;
  base: Record<string, string>;
  lms: Record<string, string>;
  sheet: Record<string, string>;
  /** Cells to write (column → text). */
  write: Record<string, string>;
  /** New baseline values for cells settled without a write. */
  settle: Record<string, string>;
  messages: string[];
}

interface PendingEdit { plan: RowPlan; col: SheetColumn; changeId: string | null; replayOutcome: Outcome | null }

class SyncError extends Error {}

@Injectable()
export class SheetSyncService {
  private readonly logger = new Logger(SheetSyncService.name);
  private polling = false;
  private reconciling = false;
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService, private readonly client: GoogleClient, private readonly writer: SheetWriterService,
    private readonly camp: CampSelectionService, private readonly audit: AuditService, private readonly config: ConfigService,
    private readonly marks: MarksReportAccessService, private readonly students: StudentChangeService,
  ) {}

  /** Resolves when every background run started so far has finished (tests). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled(this.running);
  }

  /** Start a run in the background (change notices, reconcile-all). */
  startSync(sheetId: string, trigger: string): void {
    const p = this.syncSheet(sheetId, trigger).catch((e) => this.logger.error(`Sync of ${sheetId} failed: ${sanitiseError(e)}`));
    this.running.add(p);
    void p.finally(() => this.running.delete(p));
  }

  private ready(): boolean {
    return googleWorkspaceEnabled(this.config) && realDataGateOpen(this.config) && this.client.configured();
  }

  // ── Editor identity ───────────────────────────────────────────────────────────────────────────────────────────

  private async editorFor(spreadsheetId: string, since: Date | null): Promise<Editor> {
    const hints = await this.prisma.googleEditorHint.findMany({ where: { spreadsheetId, ...(since && { receivedAt: { gte: new Date(since.getTime() - 5_000) } }) }, select: { email: true } });
    const emails = [...new Set(hints.map((h) => h.email?.toLowerCase().trim()).filter((e): e is string => !!e))];
    const domain = verifiedEditorDomain(this.config);
    if (hints.length && emails.length === 1 && hints.every((h) => !!h.email) && emails[0].endsWith(`@${domain}`)) {
      return { verified: true, email: emails[0], label: emails[0] };
    }
    return { verified: false, email: null, label: UNVERIFIED };
  }

  // ── One run ───────────────────────────────────────────────────────────────────────────────────────────────────

  async syncSheet(sheetId: string, trigger: string): Promise<SyncSummary | null> {
    const started = new Date();
    const got = await this.prisma.googleSheet.updateMany({
      where: { id: sheetId, status: 'ACTIVE', OR: [{ syncLockedUntil: null }, { syncLockedUntil: { lt: started } }] },
      data: { syncLockedUntil: new Date(started.getTime() + LEASE_MS) },
    });
    if (!got.count) return null;
    const run = await this.prisma.googleSyncRun.create({ data: { sheetId, trigger } });
    const counts = { rowsRead: 0, changesSeen: 0, applied: 0, proposed: 0, rejected: 0, conflicts: 0, failed: 0, lmsUpdates: 0 };
    try {
      await this.runOnce(sheetId, run.id, counts, started);
      const status = counts.failed ? 'PARTIAL' : 'SUCCEEDED';
      await this.prisma.googleSyncRun.update({ where: { id: run.id }, data: { ...counts, status, finishedAt: new Date() } });
      await this.prisma.googleSheet.update({
        where: { id: sheetId },
        data: {
          lastSyncedAt: new Date(), syncFailures: 0, lastSyncError: null, syncLockedUntil: null,
          ...(trigger === 'RECONCILE' && { lastReconciledAt: new Date() }),
          // Still dirty if a failed edit must be retried, or a change arrived during the run.
          ...(counts.failed ? { nextSyncAt: new Date(Date.now() + 60_000) } : { nextSyncAt: null }),
        },
      });
      if (!counts.failed) await this.prisma.googleSheet.updateMany({ where: { id: sheetId, dirtyAt: { lte: started } }, data: { dirtyAt: null } });
      // Only this spreadsheet's hints are consumed: another spreadsheet's are still waiting for its own run.
      const ss = await this.prisma.googleSheet.findUnique({ where: { id: sheetId }, select: { spreadsheetId: true } });
      if (ss?.spreadsheetId) await this.prisma.googleEditorHint.deleteMany({ where: { spreadsheetId: ss.spreadsheetId, receivedAt: { lt: started } } });
      return { runId: run.id, status, ...counts };
    } catch (e) {
      const error = sanitiseError(e);
      const sheet = await this.prisma.googleSheet.update({
        where: { id: sheetId },
        data: { syncFailures: { increment: 1 }, lastSyncError: error, syncLockedUntil: null, dirtyAt: new Date() },
      });
      await this.prisma.googleSheet.update({ where: { id: sheetId }, data: { nextSyncAt: new Date(Date.now() + retryDelay(sheet.syncFailures)) } });
      await this.prisma.googleSyncRun.update({ where: { id: run.id }, data: { ...counts, status: 'FAILED', error, finishedAt: new Date() } });
      return { runId: run.id, status: 'FAILED', ...counts, error };
    }
  }

  private async runOnce(sheetId: string, runId: string, counts: Record<string, number>, started: Date) {
    if (!realDataGateOpen(this.config)) throw new SyncError('Real student data is blocked on this instance until the data-protection review is recorded.');
    await this.writer.connection();
    const sheet = await this.writer.loadSheet(sheetId);
    if (!sheet.spreadsheetId) throw new SyncError('This spreadsheet has not been generated yet.');
    const { layout, current } = await this.writer.layoutFor(sheet);
    // The examination's questions changed since generation: the mark columns no longer line up with the questions, so
    // they are left alone (neither read nor written) until the spreadsheet is regenerated; every other column keeps
    // synchronising, so nothing typed in camp, remarks or student details is lost meanwhile.
    const skip = new Set(current ? [] : layout.filter((c) => c.group === 'MARKS' || c.key === 'maxTotal').map((c) => c.key));
    if (!current) {
      await this.prisma.googleSheet.update({ where: { id: sheetId }, data: { lastError: 'The examination\'s questions changed: the mark columns are no longer synchronised. Regenerate the spreadsheet (edits are read first).' } });
    }
    const google = this.client.get();
    const grid = await google.getValues(sheet.spreadsheetId, `'${TAB_TITLE}'!A1:${columnLetter(layout.length - 1)}`);
    const header = (grid[0] ?? []).map((v) => cellText(v));
    if (layout.some((c, i) => header[i] !== c.header)) throw new SyncError('The header row of the spreadsheet was changed (columns renamed, moved or inserted). Regenerate the spreadsheet.');

    // Rows by their hidden id.
    const sheetRows = new Map<string, CellValue[]>();
    const duplicates = new Set<string>();
    const unkeyed: Array<{ row: CellValue[]; index: number }> = [];
    grid.slice(1).forEach((row, j) => {
      const key = cellText(row[0]);
      if (!key) { if (row.some((v) => cellText(v) !== '')) unkeyed.push({ row, index: j + 1 }); return; }
      if (sheetRows.has(key)) duplicates.add(key); else sheetRows.set(key, row);
    });
    counts.rowsRead = sheetRows.size + unkeyed.length + duplicates.size;

    const [baselines, lmsRows] = await Promise.all([
      this.prisma.googleSheetRow.findMany({ where: { sheetId } }),
      this.writer.rowsFor(sheet, layout),
    ]);
    const lmsById = new Map(lmsRows.map((r) => [r.submissionId, r]));
    const versions = await this.camp.versions(lmsRows.map((r) => r.submissionId));
    const editor = await this.editorFor(sheet.spreadsheetId, sheet.lastSyncedAt);
    const collaborator = editor.verified ? await this.prisma.googleSheetCollaborator.findFirst({ where: { sheetId, email: editor.email!, status: 'ACTIVE' } }) : null;
    const groupsOn = (sheet.editableGroups ?? {}) as Record<string, boolean>;

    const plans: RowPlan[] = [];
    const restore: RowPlan[] = [];
    const campEdits = new Map<string, PendingEdit[]>();
    const identityEdits = new Map<string, PendingEdit[]>();

    const record = async (plan: RowPlan, col: SheetColumn, outcome: Outcome | 'PENDING', message: string | null): Promise<{ id: string | null; replay: Outcome | null }> => {
      const key = idempotencyKey(sheetId, plan.submissionId, col.key, plan.base[col.key] ?? '', plan.sheet[col.key] ?? '');
      const existing = await this.prisma.googleSyncChange.findUnique({ where: { idempotencyKey: key } });
      if (existing) {
        // Seen before: a decided edit is not processed twice; a FAILED one is retried (bounded).
        if (existing.outcome === 'FAILED' && existing.attempts < MAX_CHANGE_ATTEMPTS) return { id: existing.id, replay: null };
        if (existing.outcome === 'PENDING') return { id: existing.id, replay: null };
        return { id: existing.id, replay: existing.outcome === 'RESOLVED' ? 'REVERTED' : (existing.outcome as Outcome) };
      }
      counts.changesSeen++;
      const created = await this.prisma.googleSyncChange.create({
        data: {
          sheetId, runId, submissionId: plan.submissionId, studentId: plan.studentId, columnKey: col.key, columnGroup: col.group,
          sheetValue: plan.sheet[col.key] ?? '', baselineValue: plan.base[col.key] ?? '', lmsValue: plan.lms[col.key] ?? '',
          outcome, message, editorLabel: editor.label, idempotencyKey: key,
        },
      }).catch(async () => this.prisma.googleSyncChange.findUniqueOrThrow({ where: { idempotencyKey: key } }));   // a concurrent run recorded it
      return { id: created.id, replay: null };
    };
    const tally = (o: Outcome) => {
      if (o === 'APPLIED') counts.applied++; else if (o === 'PROPOSED') counts.proposed++; else if (o === 'CONFLICT') counts.conflicts++;
      else if (o === 'FAILED') counts.failed++; else counts.rejected++;
    };
    const revert = (plan: RowPlan, col: SheetColumn, message: string) => {
      plan.write[col.key] = plan.lms[col.key] ?? '';
      plan.messages.push(`${col.header}: ${message}`);
    };

    for (const b of baselines) {
      const lms = lmsById.get(b.submissionId);
      if (!lms) continue;   // the paper left this examination (moved): its row stays as it was
      const base = (b.values ?? {}) as Record<string, string>;
      const row = sheetRows.get(b.submissionId);
      const plan: RowPlan = { submissionId: b.submissionId, studentId: b.studentId, base, lms: lms.texts, sheet: {}, write: {}, settle: {}, messages: [] };
      if (!row) {
        // Deleted (or its id cleared) in the sheet: restored; the LMS never deletes a student or a paper for it.
        const keyCol = layout[0];
        plan.sheet = { rowId: '' };
        const r = await record(plan, keyCol, 'REVERTED', 'The row was deleted in the spreadsheet; it was restored (rows cannot be deleted from the LMS).');
        if (!r.replay) tally('REVERTED');
        plan.write = { ...lms.texts };
        plan.messages.push('Row restored: rows are never deleted from the LMS through the spreadsheet.');
        restore.push(plan);
        continue;
      }
      layout.forEach((c, i) => { plan.sheet[c.key] = cellText(row[i]); });
      for (const col of layout) {
        if (VOLATILE.has(col.key) || skip.has(col.key)) continue;
        const d = decide(base[col.key] ?? '', plan.sheet[col.key], lms.texts[col.key] ?? '');
        if (d.kind === 'NONE') continue;
        if (d.kind === 'LMS_TO_SHEET') { plan.write[col.key] = lms.texts[col.key] ?? ''; counts.lmsUpdates++; continue; }
        if (d.kind === 'SAME') { plan.settle[col.key] = lms.texts[col.key] ?? ''; continue; }
        if (d.kind === 'CONFLICT') {
          const r = await record(plan, col, 'CONFLICT', `Changed in the LMS (to "${lms.texts[col.key]}") and in the spreadsheet (to "${plan.sheet[col.key]}"); the LMS value was kept. An administrator can apply the spreadsheet value.`);
          if (!r.replay) tally('CONFLICT');
          revert(plan, col, 'CONFLICT — changed in the LMS too; the LMS value was kept. See the Google Workspace page.');
          continue;
        }
        // A spreadsheet edit.
        if (col.group === 'KEY' || col.group === 'PROTECTED') {
          const r = await record(plan, col, 'REVERTED', 'This column is protected; the LMS value was restored.');
          if (!r.replay) tally('REVERTED');
          revert(plan, col, 'protected column, change undone.');
          continue;
        }
        if (groupsOn[col.group] === false) {
          const r = await record(plan, col, 'REVERTED', `Editing ${col.group.toLowerCase()} columns is switched off for this spreadsheet.`);
          if (!r.replay) tally('REVERTED');
          revert(plan, col, 'editing this column is switched off.');
          continue;
        }
        if (collaborator && (collaborator.role !== 'EDITOR' || !collaborator.groups.includes(col.group))) {
          const r = await record(plan, col, 'REJECTED', `${editor.email} may not edit ${col.group.toLowerCase()} columns of this spreadsheet.`);
          if (!r.replay) tally('REJECTED');
          revert(plan, col, 'you may not edit this column.');
          continue;
        }
        if (col.group === 'CAMP' || col.group === 'REMARKS') {
          const r = await record(plan, col, 'PENDING', null);
          const list = campEdits.get(plan.submissionId) ?? [];
          list.push({ plan, col, changeId: r.id, replayOutcome: r.replay });
          campEdits.set(plan.submissionId, list);
          continue;
        }
        if (col.group === 'MARKS') { await this.handleMark(sheet, plan, col, editor, record, tally, revert); continue; }
        if (col.group === 'IDENTITY') {
          const r = await record(plan, col, 'PENDING', null);
          const list = identityEdits.get(plan.submissionId) ?? [];
          list.push({ plan, col, changeId: r.id, replayOutcome: r.replay });
          identityEdits.set(plan.submissionId, list);
          continue;
        }
        await this.handleOther(plan, col, record, tally, revert);
      }
      plans.push(plan);
    }

    // Camp selection and remarks: one version-checked change per row.
    for (const [submissionId, edits] of campEdits) {
      const fresh = edits.filter((e) => !e.replayOutcome);
      for (const e of edits.filter((x) => x.replayOutcome)) revert(e.plan, e.col, 'this change was already refused; the LMS value was restored.');
      if (!fresh.length) continue;
      const change: CampChange = {};
      const valid: PendingEdit[] = [];
      for (const e of fresh) {
        const text = e.plan.sheet[e.col.key];
        if (isFormula(text)) {
          const msg = 'Formulas are not accepted in this column; type plain text.';
          await this.finish(e.changeId, 'REJECTED', msg); tally('REJECTED'); revert(e.plan, e.col, msg); continue;
        }
        if (e.col.key === 'campStatus') {
          const parsed = parseCamp(text);
          if (!parsed.ok) { await this.finish(e.changeId, 'REJECTED', parsed.message); tally('REJECTED'); revert(e.plan, e.col, parsed.message); continue; }
          change.status = parsed.value;
        } else if (e.col.key === 'selectionRemarks') change.selectionRemarks = text;
        else if (e.col.key === 'remarks') change.remarks = text;
        valid.push(e);
      }
      if (!valid.length) continue;
      try {
        const r = await this.camp.apply(submissionId, change, versions.get(submissionId) ?? 0, {
          userId: null, role: 'GOOGLE_SHEET', via: 'GOOGLE_SHEET', label: editor.label, sheetId,
        });
        if (r.outcome === 'CONFLICT') {
          for (const e of valid) { await this.finish(e.changeId, 'CONFLICT', 'The camp selection changed in the LMS while this edit was read; the LMS value was kept.'); tally('CONFLICT'); revert(e.plan, e.col, 'CONFLICT — changed in the LMS at the same time; the LMS value was kept.'); }
          continue;
        }
        for (const e of valid) {
          await this.finish(e.changeId, 'APPLIED', null);
          tally('APPLIED');
          // The canonical text (e.g. "selected for camp" → "Selected for camp").
          const canonical = e.col.key === 'campStatus' ? CAMP_LABEL[change.status as CampStatus] : norm(e.plan.sheet[e.col.key]);
          if (canonical !== e.plan.sheet[e.col.key]) e.plan.write[e.col.key] = canonical; else e.plan.settle[e.col.key] = canonical;
          e.plan.messages.push(`${e.col.header}: saved in the LMS.`);
        }
        // The selection date follows the status (set by the LMS).
        if (change.status) {
          const fresh2 = await this.prisma.submissionCampSelection.findUnique({ where: { submissionId }, select: { selectionDate: true } });
          valid[0].plan.write.selectionDate = fresh2?.selectionDate ? fresh2.selectionDate.toISOString().slice(0, 10) : '';
        }
      } catch (e) {
        const msg = `Not saved (the LMS could not be updated: ${sanitiseError(e)}); it will be retried.`;
        for (const x of valid) { await this.fail(x.changeId, msg); tally('FAILED'); x.plan.messages.push(`${x.col.header}: ${msg}`); }
      }
    }

    // Student details (stage 5; owner decision 4): proposals for an Administrator, never applied from the sheet. The
    // cells return to the LMS values until a decision is made.
    for (const [submissionId, edits] of identityEdits) {
      for (const e of edits.filter((x) => x.replayOutcome)) {
        revert(e.plan, e.col, e.replayOutcome === 'PROPOSED' ? 'this correction already awaits an Administrator.' : 'this correction was already refused; the LMS value was restored.');
      }
      const fresh = edits.filter((x) => !x.replayOutcome);
      if (!fresh.length) continue;
      try {
        const results = await this.students.proposeForRow({
          sheet: { id: sheet.id, title: sheet.title, testId: sheet.testId, disciplineId: sheet.disciplineId },
          submissionId, studentId: fresh[0].plan.studentId, label: editor.label,
          edits: Object.fromEntries(fresh.map((e) => [e.col.key, e.plan.sheet[e.col.key]])),
        });
        for (const e of fresh) {
          const res = results[e.col.key] ?? { outcome: 'REJECTED' as const, message: 'Not handled.' };
          await this.finish(e.changeId, res.outcome, res.message, res.requestId);
          tally(res.outcome);
          revert(e.plan, e.col, res.message);
        }
      } catch (err) {
        const msg = `Not recorded (the LMS could not be updated: ${sanitiseError(err)}); it will be retried.`;
        for (const e of fresh) { await this.fail(e.changeId, msg); tally('FAILED'); e.plan.messages.push(`${e.col.header}: ${msg}`); }
      }
    }

    // Rows the sheet cannot hold safely: duplicated ids, rows without an id.
    for (const key of duplicates) this.logger.warn(`Spreadsheet ${sheetId}: row id ${key} appears more than once; only the first row is read.`);
    await this.handleUnkeyed(sheet, runId, unkeyed, layout, editor, counts);

    // Write back (only cells that must change), settle baselines, append rows the sheet does not have yet.
    const stamp = nowLabel(started);
    const toPush: Array<{ submissionId: string; studentId: string; texts: Record<string, string>; baseline: Record<string, string> }> = [];
    for (const plan of [...plans, ...restore]) {
      const dataWrites = Object.keys(plan.write).filter((k) => !VOLATILE.has(k));
      if (!dataWrites.length && !plan.messages.length && !Object.keys(plan.settle).length) continue;
      const texts: Record<string, string> = { ...plan.write };
      if (plan.messages.length) texts.syncStatus = `${stamp}: ${plan.messages.join(' ')}`.slice(0, 1000);
      if (dataWrites.length) texts.lastUpdated = stamp;
      const baseline = { ...plan.base, ...plan.settle };
      if (Object.keys(texts).length) toPush.push({ submissionId: plan.submissionId, studentId: plan.studentId, texts, baseline });
      else await this.prisma.googleSheetRow.update({ where: { sheetId_submissionId: { sheetId, submissionId: plan.submissionId } }, data: { values: baseline } });
    }
    const known = new Set(baselines.map((b) => b.submissionId));
    for (const r of lmsRows) {
      if (known.has(r.submissionId)) continue;
      toPush.push({ submissionId: r.submissionId, studentId: r.studentId, texts: { ...r.texts, lastUpdated: stamp }, baseline: {} });
      counts.lmsUpdates++;
    }
    if (toPush.length) await this.writer.pushRows(sheetId, toPush);
  }

  /**
   * A question mark changed in the spreadsheet (stage 4; owner decision 2): validated (number, 0 to the maximum, two
   * decimals), then a PENDING MarkChangeRequest for a Head Coach or Administrator — never applied directly. The cell
   * goes back to the approved mark; the row says the change awaits approval. A question without an approved mark is
   * refused (it is still in marking). The sheet's own totals are never read.
   */
  private async handleMark(
    sheet: { id: string; title: string }, plan: RowPlan, col: SheetColumn, editor: Editor,
    record: (plan: RowPlan, col: SheetColumn, outcome: Outcome | 'PENDING', message: string | null) => Promise<{ id: string | null; replay: Outcome | null }>,
    tally: (o: Outcome) => void, revert: (plan: RowPlan, col: SheetColumn, message: string) => void,
  ) {
    const r = await record(plan, col, 'PENDING', null);
    if (r.replay) { revert(plan, col, r.replay === 'PROPOSED' ? 'this change already awaits approval.' : 'this change was already refused; the approved mark was restored.'); return; }
    const parsed = parseMark(plan.sheet[col.key], col.maxMarks ?? 0);
    if (!parsed.ok) { await this.finish(r.id, 'REJECTED', parsed.message); tally('REJECTED'); revert(plan, col, parsed.message); return; }
    try {
      const res = await this.marks.proposeFromSheet({ submissionId: plan.submissionId, questionOrder: col.order!, newMarks: parsed.value, sheetId: sheet.id, sheetTitle: sheet.title, label: editor.label });
      await this.finish(r.id, res.outcome, res.message, res.requestId);
      tally(res.outcome);
      revert(plan, col, res.message);
    } catch (e) {
      const msg = `Not recorded (the LMS could not be updated: ${sanitiseError(e)}); it will be retried.`;
      await this.fail(r.id, msg); tally('FAILED'); plan.messages.push(`${col.header}: ${msg}`);
    }
  }

  /** IDENTITY edits (stage 5 adds their handling); here they are explained and reverted. */
  protected async handleOther(
    plan: RowPlan, col: SheetColumn,
    record: (plan: RowPlan, col: SheetColumn, outcome: Outcome | 'PENDING', message: string | null) => Promise<{ id: string | null; replay: Outcome | null }>,
    tally: (o: Outcome) => void, revert: (plan: RowPlan, col: SheetColumn, message: string) => void,
  ) {
    const what = 'Student detail corrections';
    const r = await record(plan, col, 'REVERTED', `${what} are not accepted from the spreadsheet yet; make them in the LMS.`);
    if (!r.replay) tally('REVERTED');
    revert(plan, col, `${what.toLowerCase()} are made in the LMS for now; change undone.`);
  }

  /**
   * Rows without a row id (typed or pasted below the data): a NEW_STUDENT proposal for an Administrator when complete
   * and valid (stage 5; owner decision 5), refused with the reason otherwise; each distinct row is handled once. Nothing
   * is ever created from the sheet. The outcome is written to the row's Sync status only after checking, just before
   * writing, that the row still holds the same content (the row has no id to find it by).
   */
  protected async handleUnkeyed(
    sheet: { id: string; title: string; testId: string; disciplineId: string; spreadsheetId: string | null },
    runId: string, rows: Array<{ row: CellValue[]; index: number }>, layout: SheetColumn[], editor: Editor, counts: Record<string, number>,
  ) {
    const google = this.client.get();
    const lastCol = columnLetter(layout.length - 1);
    const statusCol = layout.findIndex((c) => c.key === 'syncStatus');
    for (const { row, index } of rows) {
      const cells = layout.map((_, i) => cellText(row[i]));
      const key = idempotencyKey(sheet.id, 'NEW_ROW', 'row', '', cells.filter((_, i) => !['syncStatus', 'lastUpdated'].includes(layout[i].key)).join('\u0001'));
      if (await this.prisma.googleSyncChange.findUnique({ where: { idempotencyKey: key } })) continue;
      counts.changesSeen++;
      const texts = Object.fromEntries(layout.map((c, i) => [c.key, cells[i]]));
      const change = await this.prisma.googleSyncChange.create({
        data: { sheetId: sheet.id, runId, columnKey: 'row', columnGroup: 'NEW_ROW', sheetValue: cells.filter(Boolean).join(' | ').slice(0, 1000), baselineValue: '', lmsValue: '', outcome: 'PENDING', editorLabel: editor.label, idempotencyKey: key },
      }).catch(() => null);
      if (!change) continue;
      let res: { outcome: 'PROPOSED' | 'REJECTED'; message: string; requestId?: string };
      try {
        res = await this.students.proposeNewStudent({ sheet, texts, label: editor.label, syncChangeId: change.id });
      } catch (e) {
        await this.fail(change.id, `Not recorded: ${sanitiseError(e)}`);
        counts.failed++;
        continue;
      }
      await this.finish(change.id, res.outcome, res.message, res.requestId);
      if (res.outcome === 'PROPOSED') counts.proposed++; else counts.rejected++;
      if (!sheet.spreadsheetId || statusCol < 0) continue;
      const range = `'${TAB_TITLE}'!A${index + 1}:${lastCol}${index + 1}`;
      const now = (await google.getValues(sheet.spreadsheetId, range))[0] ?? [];
      const unchanged = layout.every((c, i) => c.key === 'syncStatus' || c.key === 'lastUpdated' || cellText(now[i]) === cells[i]);
      if (unchanged) await google.updateValues(sheet.spreadsheetId, `'${TAB_TITLE}'!${columnLetter(statusCol)}${index + 1}`, [[`${nowLabel()}: ${res.message}`]], 'RAW');
    }
  }

  private async finish(changeId: string | null, outcome: Outcome, message: string | null, linkedId?: string) {
    if (!changeId) return;
    await this.prisma.googleSyncChange.update({ where: { id: changeId }, data: { outcome, message, ...(linkedId && { linkedId }), nextAttemptAt: null } });
  }

  private async fail(changeId: string | null, message: string) {
    if (!changeId) return;
    await this.prisma.googleSyncChange.update({ where: { id: changeId }, data: { outcome: 'FAILED', message, attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 60_000) } });
  }

  // ── Detection and workers ─────────────────────────────────────────────────────────────────────────────────────

  /** Read the Drive change list since the stored position; mark the spreadsheets it names as dirty. */
  async pollChanges(): Promise<number> {
    const conn = await this.prisma.googleWorkspaceConnection.findUnique({ where: { id: 'default' } });
    if (!conn || conn.status !== 'CONNECTED') return 0;
    const google = this.client.get();
    let token = conn.changesPageToken ?? (await google.getStartPageToken(conn.sharedDriveId));
    const fileIds = new Set<string>();
    for (let i = 0; i < 20; i++) {
      let page;
      try {
        page = await google.listChanges(conn.sharedDriveId, token);
      } catch (e) {
        // Only a page token Google says is invalid or expired starts again from now (every active spreadsheet is then
        // treated as changed, so nothing in between is missed). Authentication, permission, quota, not-found and
        // server errors are real failures: they surface (the run fails and is retried) and the position is kept.
        if (!(e instanceof GoogleApiError) || !e.invalidPageToken) throw e;
        const fresh = await google.getStartPageToken(conn.sharedDriveId);
        const { count } = await this.prisma.googleSheet.updateMany({ where: { status: 'ACTIVE' }, data: { dirtyAt: new Date() } });
        await this.prisma.googleWorkspaceConnection.update({ where: { id: 'default' }, data: { changesPageToken: fresh, lastChangesCheckAt: new Date() } });
        this.logger.warn(`Drive change position was refused (${e.status}); restarted from now and marked ${count} spreadsheet(s) for synchronisation.`);
        return count;
      }
      for (const c of page.changes) fileIds.add(c.fileId);
      if (page.nextPageToken) { token = page.nextPageToken; continue; }
      if (page.newStartPageToken) token = page.newStartPageToken;
      break;
    }
    const { count } = fileIds.size
      ? await this.prisma.googleSheet.updateMany({ where: { status: 'ACTIVE', spreadsheetId: { in: [...fileIds] } }, data: { dirtyAt: new Date() } })
      : { count: 0 };
    await this.prisma.googleWorkspaceConnection.update({ where: { id: 'default' }, data: { changesPageToken: token, lastChangesCheckAt: new Date() } });
    return count;
  }

  /** Synchronise every dirty spreadsheet whose retry time has come. */
  async syncDue(): Promise<number> {
    const now = new Date();
    const due = await this.prisma.googleSheet.findMany({
      where: { status: 'ACTIVE', dirtyAt: { not: null }, OR: [{ nextSyncAt: null }, { nextSyncAt: { lte: now } }] },
      select: { id: true }, orderBy: { dirtyAt: 'asc' }, take: 20,
    });
    for (const s of due) await this.syncSheet(s.id, 'CHANGES');
    return due.length;
  }

  @Interval('google-sheet-changes', 60_000)
  async tick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.polling || !this.ready()) return;
    this.polling = true;
    try {
      await this.pollChanges();
      await this.syncDue();
    } catch (e) {
      this.logger.error(`Change detection failed: ${sanitiseError(e)}`);
    } finally {
      this.polling = false;
    }
  }

  @Interval('google-sheet-reconcile', 30 * 60_000)
  async reconcileTick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.reconciling || !this.ready()) return;
    this.reconciling = true;
    try {
      await this.reconcileAll();
    } catch (e) {
      this.logger.error(`Reconciliation failed: ${sanitiseError(e)}`);
    } finally {
      this.reconciling = false;
    }
  }

  /** The periodic full reconciliation: every active spreadsheet, whether or not a change was seen. */
  async reconcileAll(): Promise<number> {
    const conn = await this.prisma.googleWorkspaceConnection.findUnique({ where: { id: 'default' } });
    if (!conn || conn.status !== 'CONNECTED') return 0;
    const sheets = await this.prisma.googleSheet.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
    for (const s of sheets) await this.syncSheet(s.id, 'RECONCILE');
    await this.prisma.googleWorkspaceConnection.update({ where: { id: 'default' }, data: { lastReconciledAt: new Date() } });
    return sheets.length;
  }

  // ── Super Administrator views and actions ─────────────────────────────────────────────────────────────────────

  async syncNow(sheetId: string, user: AuthUser) {
    const s = await this.prisma.googleSheet.findUnique({ where: { id: sheetId } });
    if (!s) throw new AppError(HttpStatus.NOT_FOUND, 'SHEET_NOT_FOUND', 'This spreadsheet is not known to the LMS (it may have been removed). Reload the page.');
    if (s.status !== 'ACTIVE') throw new AppError(HttpStatus.CONFLICT, 'SHEET_NOT_READY', `This spreadsheet is ${s.status.toLowerCase()}; only active spreadsheets are synchronised.`);
    const r = await this.syncSheet(sheetId, 'MANUAL');
    if (!r) throw new AppError(HttpStatus.CONFLICT, 'SYNC_IN_PROGRESS', 'This spreadsheet is being synchronised right now. Try again in a moment.');
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_SHEET_SYNCED', entity: 'GoogleSheet', entityId: sheetId, metadata: { runId: r.runId, status: r.status } });
    return r;
  }

  async reconcileNow(user: AuthUser) {
    await this.writer.connection();
    const p = this.reconcileAll().catch((e) => this.logger.error(`Reconciliation failed: ${sanitiseError(e)}`));
    this.running.add(p);
    void p.finally(() => this.running.delete(p));
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_WORKSPACE_RECONCILE', entity: 'GoogleWorkspaceConnection', entityId: 'default', metadata: {} });
    return { started: true };
  }

  async runs(f: { sheetId?: string; limit?: number }) {
    const rows = await this.prisma.googleSyncRun.findMany({ where: { ...(f.sheetId && { sheetId: f.sheetId }) }, orderBy: { startedAt: 'desc' }, take: Math.min(f.limit ?? 50, 200) });
    return rows;
  }

  async changes(f: { sheetId?: string; outcome?: string; page?: number; limit?: number }) {
    const limit = Math.min(f.limit ?? 50, 200);
    const page = Math.max(1, f.page ?? 1);
    const where: Prisma.GoogleSyncChangeWhereInput = { ...(f.sheetId && { sheetId: f.sheetId }), ...(f.outcome && { outcome: f.outcome as never }) };
    const [rows, total] = await Promise.all([
      this.prisma.googleSyncChange.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.googleSyncChange.count({ where }),
    ]);
    const subs = await this.prisma.testSubmission.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.submissionId).filter((x): x is string => !!x))] } },
      select: { id: true, publicCode: true, student: { select: { firstName: true, lastName: true } } },
    });
    const byId = new Map(subs.map((s) => [s.id, s]));
    return {
      data: rows.map((r) => ({
        id: r.id, sheetId: r.sheetId, submissionId: r.submissionId, paperCode: r.submissionId ? byId.get(r.submissionId)?.publicCode ?? null : null,
        student: r.submissionId ? (() => { const s = byId.get(r.submissionId!); return s ? `${s.student.firstName} ${s.student.lastName}`.trim() : null; })() : null,
        column: r.columnKey, group: r.columnGroup, sheetValue: r.sheetValue, baselineValue: r.baselineValue, lmsValue: r.lmsValue,
        outcome: r.outcome, message: r.message, editor: r.editorLabel, attempts: r.attempts, linkedId: r.linkedId,
        createdAt: r.createdAt, resolvedAt: r.resolvedAt, resolution: r.resolution,
      })),
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /**
   * Resolve a conflict (or a failed edit): KEEP_LMS closes it (the sheet already shows the LMS value); APPLY_SHEET
   * applies the spreadsheet's value to the LMS on purpose (camp selection and remarks only), audited as this user.
   */
  async resolve(changeId: string, action: 'KEEP_LMS' | 'APPLY_SHEET', note: string | undefined, user: AuthUser) {
    const c = await this.prisma.googleSyncChange.findUnique({ where: { id: changeId } });
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'SYNC_CHANGE_NOT_FOUND', 'This change is not recorded. Reload the page.');
    if (!['CONFLICT', 'FAILED'].includes(c.outcome)) throw new AppError(HttpStatus.CONFLICT, 'SYNC_CHANGE_NOT_OPEN', `This change is ${c.outcome.toLowerCase()}; only conflicts and failed changes are resolved here.`);
    if (action === 'APPLY_SHEET') {
      if (!['CAMP', 'REMARKS'].includes(c.columnGroup) || !c.submissionId) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'RESOLUTION_NOT_SUPPORTED', 'Only camp selection and remarks can be applied from here; correct marks and student details through their own approval steps.');
      }
      const change: CampChange = {};
      if (c.columnKey === 'campStatus') {
        const parsed = parseCamp(c.sheetValue);
        if (!parsed.ok) throw new AppError(HttpStatus.BAD_REQUEST, 'SHEET_VALUE_INVALID', parsed.message);
        change.status = parsed.value;
      } else if (c.columnKey === 'selectionRemarks') change.selectionRemarks = c.sheetValue;
      else change.remarks = c.sheetValue;
      const who = await this.prisma.user.findUnique({ where: { id: user.id }, select: { firstName: true, lastName: true, username: true } });
      await this.camp.apply(c.submissionId, change, null, { userId: user.id, role: user.role, via: 'LMS', label: who ? `${who.firstName} ${who.lastName}`.trim() || who.username : user.username, sheetId: c.sheetId });
      await this.prisma.googleSheet.update({ where: { id: c.sheetId }, data: { dirtyAt: new Date() } });
    }
    const resolution = `${action === 'KEEP_LMS' ? 'Kept the LMS value' : 'Applied the spreadsheet value'}${note ? `: ${note}` : ''}`.slice(0, 500);
    await this.prisma.googleSyncChange.update({ where: { id: changeId }, data: { outcome: 'RESOLVED', resolvedAt: new Date(), resolvedById: user.id, resolution } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_SYNC_CHANGE_RESOLVED', entity: 'GoogleSyncChange', entityId: changeId, metadata: { action, column: c.columnKey, sheetId: c.sheetId, note: note ?? null } });
    return (await this.changes({ sheetId: c.sheetId, outcome: undefined, limit: 200 })).data.find((x) => x.id === changeId);
  }

  // ── Apps Script notice ────────────────────────────────────────────────────────────────────────────────────────

  /** A verified notice: remember the reported editor, mark the spreadsheet dirty, synchronise it now. */
  async notice(spreadsheetId: string, editor: string | null): Promise<void> {
    const sheet = await this.prisma.googleSheet.findUnique({ where: { spreadsheetId }, select: { id: true, status: true } });
    if (!sheet || sheet.status !== 'ACTIVE') return;
    await this.prisma.googleEditorHint.create({ data: { spreadsheetId, email: editor?.toLowerCase().trim() || null } });
    await this.prisma.googleSheet.update({ where: { id: sheet.id }, data: { dirtyAt: new Date() } });
    if (this.config.get('WORKERS_ENABLED') !== 'false') this.startSync(sheet.id, 'NOTICE');
  }
}
