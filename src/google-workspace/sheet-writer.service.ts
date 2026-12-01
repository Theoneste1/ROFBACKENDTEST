/**
 * LMS → spreadsheet. Builds every row of a spreadsheet from the database (the marks come from the marks report's own
 * computation — MarksReportsService.build — so the sheet shows exactly the approved marks and the official total the
 * LMS reports show), writes them, and records each row's baseline (GoogleSheetRow).
 *
 * Safety rules:
 *   - values are written RAW, so nothing a student or collaborator typed is ever evaluated as a formula; only the paper
 *     link, a HYPERLINK formula the LMS builds from a Drive URL, is written USER_ENTERED;
 *   - rows are written by their developer metadata (the submission id), so a sorted or moved row still receives its
 *     own values; a row a collaborator deleted is restored, never treated as "delete the student";
 *   - protected ranges keep the key, identity of the row and computed columns out of collaborators' reach (the
 *     synchronisation checks every change again: protection is never the only control).
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MarksReportsService } from '../marks-reports/marks-reports.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DriveFoldersService, fillTemplate } from './drive-folders.service.js';
import { ROW_KEY, type CellValue, type GoogleApi } from './google-api.js';
import { GoogleClient } from './google-client.js';
import { assertRealDataGate } from './google-config.js';
import {
  CAMP_LABEL, DASH, GENDER_LABEL, TAB_TITLE, buildLayout, cellText, columnLetter, hyperlink, layoutShape, questionShape,
  type CampStatus, type EditableGroup, type SheetColumn,
} from './sheet-layout.js';

/** The caller the background jobs use to read the marks report (a Super Administrator's reach; never stored as an actor). */
export const SYSTEM_READER: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', role: 'SUPER_ADMIN', divisionId: null, gradeLevel: null };

/** Columns whose cells are bookkeeping, not data: never compared, never accepted. */
export const VOLATILE = new Set(['lastUpdated', 'syncStatus']);

export interface SheetRowData {
  submissionId: string;
  studentId: string;
  /** Every column's text (what the cell means), by column key. */
  texts: Record<string, string>;
}

type SheetRecord = Prisma.GoogleSheetGetPayload<{ include: { test: { select: { title: true } }; discipline: { select: { name: true } } } }>;

export const nowLabel = (d = new Date()) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export function sanitiseError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/Bearer\s+[\w.-]+/gi, 'Bearer [hidden]').replace(/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, '[key hidden]').slice(0, 500);
}

@Injectable()
export class SheetWriterService {
  private readonly logger = new Logger(SheetWriterService.name);
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService, private readonly client: GoogleClient, private readonly folders: DriveFoldersService,
    private readonly marks: MarksReportsService, private readonly audit: AuditService, private readonly config: ConfigService,
  ) {}

  private google(): GoogleApi { return this.client.get(); }

  async loadSheet(id: string): Promise<SheetRecord> {
    const s = await this.prisma.googleSheet.findUnique({ where: { id }, include: { test: { select: { title: true } }, discipline: { select: { name: true } } } });
    if (!s) throw new AppError(HttpStatus.NOT_FOUND, 'SHEET_NOT_FOUND', 'This spreadsheet is not known to the LMS (it may have been removed). Reload the page.');
    return s;
  }

  async connection() {
    const c = await this.prisma.googleWorkspaceConnection.findUnique({ where: { id: 'default' } });
    if (!c || c.status !== 'CONNECTED') {
      throw new AppError(HttpStatus.CONFLICT, 'GOOGLE_NOT_CONNECTED', 'Google Workspace is not connected. A Super Administrator connects the ROF Shared Drive first.');
    }
    return c;
  }

  // ── Rows from the database ────────────────────────────────────────────────────────────────────────────────────

  /** Paper links by submission id (stage 2 fills this from the Drive copies; none before). */
  async paperLinks(sheetId: string): Promise<Map<string, string>> {
    // The newest COPIED version of each paper backs its link (older versions' copies are SUPERSEDED, kept in Drive).
    const copies = await this.prisma.googleDrivePaperCopy.findMany({
      where: { sheetId, status: 'COPIED', driveUrl: { not: null } },
      orderBy: { versionNumber: 'desc' }, select: { submissionId: true, driveUrl: true },
    });
    const links = new Map<string, string>();
    for (const c of copies) if (!links.has(c.submissionId)) links.set(c.submissionId, c.driveUrl!);
    return links;
  }

  async questionsOf(testId: string) {
    return this.prisma.testQuestion.findMany({ where: { testId }, select: { id: true, order: true, maxMarks: true }, orderBy: { order: 'asc' } });
  }

  /** The layout to use: the sheet's own, unless the test's questions changed since (then null: regenerate first). */
  async layoutFor(sheet: { layout: unknown; testId: string }): Promise<{ layout: SheetColumn[]; current: boolean }> {
    const questions = await this.questionsOf(sheet.testId);
    const fresh = buildLayout(questions);
    const stored = Array.isArray(sheet.layout) ? (sheet.layout as unknown as SheetColumn[]) : null;
    if (!stored) return { layout: fresh, current: true };
    return { layout: stored, current: layoutShape(stored) === questionShape(questions) };
  }

  async rowsFor(sheet: SheetRecord, layout: SheetColumn[], reader: AuthUser = SYSTEM_READER): Promise<SheetRowData[]> {
    const report = await this.marks.build({
      programmeId: sheet.disciplineId, testIds: [sheet.testId],
      columns: ['fullName', 'schoolName', 'schoolCode', 'level', 'grade', 'test'],
      options: { showCheating: false, showCamp: false, showPaper: false },
    }, reader);
    const ids = report.rows.map((r) => r.submissionId);
    const [students, camps, links] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: report.rows.map((r) => r.studentId) } }, select: { id: true, gender: true, gradeLevel: true } }),
      this.prisma.submissionCampSelection.findMany({ where: { submissionId: { in: ids } } }),
      this.paperLinks(sheet.id),
    ]);
    const studentById = new Map(students.map((s) => [s.id, s]));
    const campBy = new Map(camps.map((c) => [c.submissionId, c]));
    const maxTotal = layout.filter((c) => c.group === 'MARKS').reduce((a, c) => a + (c.maxMarks ?? 0), 0);
    return report.rows.map((r) => {
      const st = studentById.get(r.studentId);
      const camp = campBy.get(r.submissionId);
      const texts: Record<string, string> = {};
      for (const col of layout) {
        let v: string;
        switch (col.key) {
          case 'rowId': v = r.submissionId; break;
          case 'studentId': v = r.studentId; break;
          case 'studentName': v = r.info.fullName ?? ''; break;
          case 'schoolCode': v = r.info.schoolCode ?? ''; break;
          case 'schoolName': v = r.info.schoolName ?? ''; break;
          case 'level': v = st?.gradeLevel ?? ''; break;
          case 'gender': v = st?.gender ? GENDER_LABEL[st.gender] : ''; break;
          case 'olympiadLevel': v = r.info.level ?? ''; break;
          case 'programme': v = sheet.discipline.name; break;
          case 'examination': v = sheet.test.title; break;
          case 'round': v = sheet.roundLabel; break;
          case 'total': v = r.total === null ? DASH : cellText(r.total); break;
          case 'maxTotal': v = cellText(maxTotal); break;
          case 'markingStatus': v = r.progressLabel; break;
          case 'paperLink': { const url = links.get(r.submissionId); v = url ? hyperlink(url) : ''; break; }
          case 'campStatus': v = CAMP_LABEL[(camp?.status ?? 'NOT_ASSESSED') as CampStatus]; break;
          case 'selectionRemarks': v = camp?.selectionRemarks ?? ''; break;
          case 'selectionDate': v = camp?.selectionDate ? camp.selectionDate.toISOString().slice(0, 10) : ''; break;
          case 'remarks': v = camp?.remarks ?? ''; break;
          case 'lastUpdated': case 'syncStatus': v = ''; break;
          default: {
            if (col.group === 'MARKS' && col.order) {
              const cell = r.cells[col.order - 1];
              v = cell && cell.approved !== null ? cellText(cell.approved) : DASH;
            } else v = '';
          }
        }
        texts[col.key] = v;
      }
      return { submissionId: r.submissionId, studentId: r.studentId, texts };
    });
  }

  /** RAW cell values of a row (marks and totals as numbers; the paper link left out: null = not written). */
  rawCells(layout: SheetColumn[], texts: Record<string, string>, skip: Set<string> = new Set()): Array<CellValue | null> {
    return layout.map((c) => {
      if (c.key === 'paperLink' || skip.has(c.key) || texts[c.key] === undefined) return null;
      const t = texts[c.key];
      if ((c.group === 'MARKS' || c.key === 'total' || c.key === 'maxTotal') && t !== DASH && t !== '' && Number.isFinite(Number(t))) return Number(t);
      return t;
    });
  }

  // ── Generation ────────────────────────────────────────────────────────────────────────────────────────────────

  /** Start generating in the background (the request returns at once; the dashboard shows the progress). */
  start(sheetId: string, actor: AuthUser): void {
    if (this.running.has(sheetId)) return;
    const job = this.generate(sheetId, actor)
      .catch((e) => this.logger.error(`Spreadsheet ${sheetId} generation failed: ${sanitiseError(e)}`))
      .finally(() => this.running.delete(sheetId));
    this.running.set(sheetId, job);
  }

  /** Resolves when every generation started so far has finished (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled(this.running.values());
  }

  async generate(sheetId: string, actor: AuthUser): Promise<void> {
    try {
      await this.generateNow(sheetId, actor);
    } catch (e) {
      await this.prisma.googleSheet.update({ where: { id: sheetId }, data: { status: 'FAILED', lastError: sanitiseError(e) } });
      throw e;
    }
  }

  private async generateNow(sheetId: string, actor: AuthUser): Promise<void> {
    assertRealDataGate(this.config);
    const conn = await this.connection();
    let sheet = await this.loadSheet(sheetId);
    const google = this.google();

    // 1. Folders (idempotent) and the spreadsheet file (found again by its appProperties after a crash).
    const segments = fillTemplate(conn.folderTemplate, { year: sheet.year, programme: sheet.discipline.name, round: sheet.roundLabel, test: sheet.test.title });
    const ctx = { sharedDriveId: conn.sharedDriveId, rootFolderId: conn.rootFolderId };
    const roundFolderId = await this.folders.ensurePath(ctx, segments);
    const papersFolderId = await this.folders.ensurePath(ctx, [...segments, conn.papersFolderName]);
    const file = (await google.findFileByAppProperty(conn.sharedDriveId, 'rofSheetId', sheet.id))
      ?? (await google.createSpreadsheetFile(conn.sharedDriveId, roundFolderId, sheet.title, { rofSheetId: sheet.id, rofTestId: sheet.testId }));
    const tabId = (await google.getTabs(file.id))[0]?.sheetId ?? 0;
    sheet = await this.prisma.googleSheet.update({
      where: { id: sheet.id },
      data: { spreadsheetId: file.id, spreadsheetUrl: file.webViewLink ?? `https://docs.google.com/spreadsheets/d/${file.id}/edit`, tabId, roundFolderId, papersFolderId },
      include: { test: { select: { title: true } }, discipline: { select: { name: true } } },
    });

    // 2. Rows from the database.
    const layout = buildLayout(await this.questionsOf(sheet.testId));
    const rows = await this.rowsFor(sheet, layout, actor);
    const written = nowLabel();
    for (const r of rows) r.texts.lastUpdated = written;

    // 3. Structure: tab name, frozen header, hidden row id, dropdowns; old row metadata removed (a retry starts clean).
    const lastCol = layout.length;
    const colOf = (key: string) => layout.findIndex((c) => c.key === key);
    const list = (key: string, values: string[]) => ({
      setDataValidation: {
        range: { sheetId: tabId, startRowIndex: 1, startColumnIndex: colOf(key), endColumnIndex: colOf(key) + 1 },
        rule: { condition: { type: 'ONE_OF_LIST', values: values.map((v) => ({ userEnteredValue: v })) }, strict: false, showCustomUi: true },
      },
    });
    await google.batchUpdate(file.id, [
      { deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: { metadataKey: ROW_KEY } } } },
      { updateSheetProperties: { properties: { sheetId: tabId, title: TAB_TITLE, gridProperties: { frozenRowCount: 1 } }, fields: 'title,gridProperties.frozenRowCount' } },
      { updateDimensionProperties: { range: { sheetId: tabId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } },
      { repeatCell: { range: { sheetId: tabId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: lastCol }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } },
      list('campStatus', Object.values(CAMP_LABEL)),
      list('gender', Object.values(GENDER_LABEL)),
      list('level', ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']),
    ]).catch(async (e) => {
      // deleteDeveloperMetadata fails when there is none yet on some API versions: retry the rest without it.
      this.logger.warn(`Structure update retried without metadata cleanup: ${sanitiseError(e)}`);
      await google.batchUpdate(file.id, [
        { updateSheetProperties: { properties: { sheetId: tabId, title: TAB_TITLE, gridProperties: { frozenRowCount: 1 } }, fields: 'title,gridProperties.frozenRowCount' } },
        { updateDimensionProperties: { range: { sheetId: tabId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } },
        list('campStatus', Object.values(CAMP_LABEL)), list('gender', Object.values(GENDER_LABEL)), list('level', ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']),
      ]);
    });

    // 4. Values (RAW), then the links (USER_ENTERED, LMS-built formulas only), then one metadata key per data row.
    await google.updateValues(file.id, `'${TAB_TITLE}'!A1`, [layout.map((c) => c.header), ...rows.map((r) => this.rawCells(layout, r.texts))], 'RAW');
    const linkCol = colOf('paperLink');
    if (rows.length) {
      await google.updateValues(file.id, `'${TAB_TITLE}'!${columnLetter(linkCol)}2`, rows.map((r) => [r.texts.paperLink]), 'USER_ENTERED');
    }
    for (let i = 0; i < rows.length; i += 500) {
      await google.batchUpdate(file.id, rows.slice(i, i + 500).map((r, j) => ({
        createDeveloperMetadata: { developerMetadata: {
          metadataKey: ROW_KEY, metadataValue: r.submissionId, visibility: 'DOCUMENT',
          location: { dimensionRange: { sheetId: tabId, dimension: 'ROWS', startIndex: i + j + 1, endIndex: i + j + 2 } },
        } },
      })));
    }

    // 5. Baselines and protections; then the sheet is ACTIVE.
    await this.prisma.$transaction([
      this.prisma.googleSheetRow.deleteMany({ where: { sheetId: sheet.id } }),
      this.prisma.googleSheetRow.createMany({ data: rows.map((r) => ({ sheetId: sheet.id, submissionId: r.submissionId, studentId: r.studentId, values: r.texts, writtenAt: new Date() })) }),
      this.prisma.googleSheet.update({
        where: { id: sheet.id },
        data: { layout: layout as unknown as Prisma.InputJsonValue, status: 'ACTIVE', generatedAt: new Date(), lastSyncedAt: new Date(), rowCount: rows.length, lastError: null, dirtyAt: null },
      }),
    ]);
    await this.applyProtections(sheet.id);
    await this.audit.log({
      actorId: actor.id === SYSTEM_READER.id ? null : actor.id, actorRole: actor.role, action: 'GOOGLE_SHEET_GENERATED', entity: 'GoogleSheet', entityId: sheet.id,
      metadata: { testId: sheet.testId, year: sheet.year, round: sheet.roundLabel, rows: rows.length, questions: layout.filter((c) => c.group === 'MARKS').length, spreadsheetId: file.id },
    });
  }

  // ── Protections ───────────────────────────────────────────────────────────────────────────────────────────────

  /** Replace this integration's protected ranges: protected columns for the service account only; each editable group for its collaborators. */
  async applyProtections(sheetId: string): Promise<void> {
    const sheet = await this.prisma.googleSheet.findUniqueOrThrow({ where: { id: sheetId }, include: { collaborators: { where: { status: 'ACTIVE', role: 'EDITOR' } } } });
    if (!sheet.spreadsheetId || sheet.tabId === null || !Array.isArray(sheet.layout)) return;
    const google = this.google();
    const sa = google.serviceAccountEmail();
    const layout = sheet.layout as unknown as SheetColumn[];
    const groupsOn = (sheet.editableGroups ?? {}) as Record<string, boolean>;
    const editorsOf = (col: SheetColumn): string[] => {
      if (col.group === 'KEY' || col.group === 'PROTECTED' || !groupsOn[col.group]) return [sa];
      return [sa, ...sheet.collaborators.filter((c) => c.groups.includes(col.group as EditableGroup)).map((c) => c.email)].sort();
    };
    // Adjacent columns with the same editors share one protected range.
    const runs: Array<{ start: number; end: number; editors: string[]; group: string }> = [];
    layout.forEach((col, i) => {
      const editors = editorsOf(col);
      const last = runs[runs.length - 1];
      if (last && last.end === i && last.editors.join() === editors.join()) last.end = i + 1;
      else runs.push({ start: i, end: i + 1, editors, group: col.group });
    });
    const old = Array.isArray(sheet.protectionIds) ? (sheet.protectionIds as number[]) : [];
    if (old.length) {
      try {
        await google.batchUpdate(sheet.spreadsheetId, old.map((id) => ({ deleteProtectedRange: { protectedRangeId: id } })));
      } catch {
        for (const id of old) await google.batchUpdate(sheet.spreadsheetId, [{ deleteProtectedRange: { protectedRangeId: id } }]).catch(() => undefined);
      }
    }
    const requests = [
      { addProtectedRange: { protectedRange: { range: { sheetId: sheet.tabId, startRowIndex: 0, endRowIndex: 1 }, description: 'ROF LMS: header', warningOnly: false, editors: { users: [sa] } } } },
      ...runs.map((r) => ({ addProtectedRange: { protectedRange: {
        range: { sheetId: sheet.tabId, startRowIndex: 1, startColumnIndex: r.start, endColumnIndex: r.end },
        description: `ROF LMS: ${r.editors.length === 1 ? 'protected' : 'editable'} columns`, warningOnly: false, editors: { users: r.editors },
      } } })),
    ];
    const replies = await google.batchUpdate(sheet.spreadsheetId, requests);
    const ids = replies.map((r) => r.addProtectedRange?.protectedRange?.protectedRangeId).filter((x): x is number => typeof x === 'number');
    await this.prisma.googleSheet.update({ where: { id: sheetId }, data: { protectionIds: ids } });
  }

  // ── Writing rows later (sync, new submissions, new paper links) ──────────────────────────────────────────────

  /**
   * Write these rows (texts by column key; keys absent are left as they are) and record them as the baseline. Rows not
   * found in the sheet (deleted by a collaborator) and rows never written (new submissions) are appended at the end.
   */
  async pushRows(sheetId: string, rows: Array<{ submissionId: string; studentId: string; texts: Record<string, string>; baseline: Record<string, string> }>): Promise<{ written: number; appended: number }> {
    if (!rows.length) return { written: 0, appended: 0 };
    const sheet = await this.prisma.googleSheet.findUniqueOrThrow({ where: { id: sheetId } });
    if (!sheet.spreadsheetId || sheet.tabId === null || !Array.isArray(sheet.layout)) return { written: 0, appended: 0 };
    const google = this.google();
    const layout = sheet.layout as unknown as SheetColumn[];
    const linkCol = layout.findIndex((c) => c.key === 'paperLink');
    const known = new Set((await this.prisma.googleSheetRow.findMany({ where: { sheetId, submissionId: { in: rows.map((r) => r.submissionId) } }, select: { submissionId: true } })).map((r) => r.submissionId));
    const existing = rows.filter((r) => known.has(r.submissionId));
    const fresh = rows.filter((r) => !known.has(r.submissionId));

    const { missing } = existing.length
      ? await google.updateRowsByKey(sheet.spreadsheetId, existing.map((r) => ({ key: r.submissionId, values: this.rawCells(layout, r.texts) })), 'RAW')
      : { missing: [] as string[] };
    const linkRows = existing.filter((r) => r.texts.paperLink !== undefined && !missing.includes(r.submissionId));
    if (linkRows.length) {
      await google.updateRowsByKey(sheet.spreadsheetId, linkRows.map((r) => ({ key: r.submissionId, values: layout.map((_, i) => (i === linkCol ? r.texts.paperLink : null)) })), 'USER_ENTERED');
    }

    const toAppend = [...fresh, ...existing.filter((r) => missing.includes(r.submissionId))];
    if (toAppend.length) {
      const colA = await google.getValues(sheet.spreadsheetId, `'${TAB_TITLE}'!A1:A`);
      const start = Math.max(colA.length, 1);   // grid row index of the first appended row
      // A restored or new row is written whole: every column from the merged texts.
      const full = toAppend.map((r) => ({ ...r.baseline, ...r.texts }));
      await google.updateValues(sheet.spreadsheetId, `'${TAB_TITLE}'!A${start + 1}`, full.map((t) => this.rawCells(layout, t)), 'RAW');
      await google.updateValues(sheet.spreadsheetId, `'${TAB_TITLE}'!${columnLetter(linkCol)}${start + 1}`, full.map((t) => [t.paperLink ?? '']), 'USER_ENTERED');
      await google.batchUpdate(sheet.spreadsheetId, toAppend.map((r, j) => ({
        createDeveloperMetadata: { developerMetadata: {
          metadataKey: ROW_KEY, metadataValue: r.submissionId, visibility: 'DOCUMENT',
          location: { dimensionRange: { sheetId: sheet.tabId, dimension: 'ROWS', startIndex: start + j, endIndex: start + j + 1 } },
        } },
      })));
    }

    const now = new Date();
    await this.prisma.$transaction(rows.map((r) => this.prisma.googleSheetRow.upsert({
      where: { sheetId_submissionId: { sheetId, submissionId: r.submissionId } },
      create: { sheetId, submissionId: r.submissionId, studentId: r.studentId, values: { ...r.baseline, ...r.texts }, writtenAt: now },
      update: { values: { ...r.baseline, ...r.texts }, writtenAt: now },
    })));
    await this.prisma.googleSheet.update({ where: { id: sheetId }, data: { rowCount: await this.prisma.googleSheetRow.count({ where: { sheetId } }) } });
    return { written: existing.length - missing.length, appended: toAppend.length };
  }
}
