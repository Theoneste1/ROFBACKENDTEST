/**
 * Google Workspace administration (Super Administrators, settings.manageSystem): the connection to the ROF Shared
 * Drive, the spreadsheets (one per test, year and examination round), their editable column groups and their
 * collaborators. Every change is audited. Credentials never pass through here (environment only).
 *
 * Collaborators (owner instruction, part 5): Viewer, Commenter or Editor on ONE spreadsheet (restricted sharing with a
 * named Google account, never "anyone with the link"), Viewer on that spreadsheet's papers folder only, and — Editors —
 * the column groups they may edit. People outside ROF need no LMS account.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { pathSegments } from './drive-folders.service.js';
import { GoogleApiError, type DriveRole } from './google-api.js';
import { GoogleClient } from './google-client.js';
import { assertRealDataGate, googleWorkspaceEnabled, realDataGateOpen } from './google-config.js';
import { COLUMN_GROUPS, DEFAULT_EDITABLE_GROUPS, type EditableGroup } from './sheet-layout.js';
import { SheetWriterService, sanitiseError } from './sheet-writer.service.js';
import { SheetSyncService } from './sheet-sync.service.js';

const DRIVE_ROLE: Record<'VIEWER' | 'COMMENTER' | 'EDITOR', DriveRole> = { VIEWER: 'reader', COMMENTER: 'commenter', EDITOR: 'writer' };
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const err = {
  sheet: () => new AppError(HttpStatus.NOT_FOUND, 'SHEET_NOT_FOUND', 'This spreadsheet is not known to the LMS (it may have been removed). Reload the page.'),
  collaborator: () => new AppError(HttpStatus.NOT_FOUND, 'COLLABORATOR_NOT_FOUND', 'This collaborator is not on this spreadsheet. Reload the page.'),
  google: (e: unknown) => new AppError(HttpStatus.BAD_GATEWAY, 'GOOGLE_REQUEST_FAILED', `Google refused or failed the request: ${sanitiseError(e)} Nothing was changed in the LMS; try again.`),
};

@Injectable()
export class GoogleWorkspaceService {
  constructor(
    private readonly prisma: PrismaService, private readonly client: GoogleClient, private readonly writer: SheetWriterService,
    private readonly audit: AuditService, private readonly config: ConfigService, private readonly sync: SheetSyncService,
  ) {}

  private actor(user: AuthUser) { return { actorId: user.id, actorRole: user.role }; }

  // ── Overview ──────────────────────────────────────────────────────────────────────────────────────────────────

  async overview() {
    const conn = await this.prisma.googleWorkspaceConnection.findUnique({ where: { id: 'default' } });
    const [sheets, rows, collaborators, byStatus, camps] = await Promise.all([
      this.prisma.googleSheet.count({ where: { status: { not: 'DISCONNECTED' } } }),
      this.prisma.googleSheetRow.count(),
      this.prisma.googleSheetCollaborator.count({ where: { status: 'ACTIVE' } }),
      this.prisma.googleSheet.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.submissionCampSelection.count({ where: { status: { not: 'NOT_ASSESSED' } } }),
    ]);
    const lastSynced = await this.prisma.googleSheet.aggregate({ _max: { lastSyncedAt: true } });
    const changes = Object.fromEntries((await this.prisma.googleSyncChange.groupBy({ by: ['outcome'], _count: { _all: true } })).map((p) => [p.outcome, p._count._all]));
    const dirty = await this.prisma.googleSheet.count({ where: { status: 'ACTIVE', dirtyAt: { not: null } } });
    const lastFailedSync = await this.prisma.googleSyncRun.findFirst({ where: { status: 'FAILED' }, orderBy: { startedAt: 'desc' }, select: { startedAt: true, error: true, sheetId: true } });
    const papers = Object.fromEntries((await this.prisma.googleDrivePaperCopy.groupBy({ by: ['status'], _count: { _all: true } })).map((p) => [p.status, p._count._all]));
    return {
      enabled: googleWorkspaceEnabled(this.config),
      credentialsConfigured: this.client.configured(),
      realDataApproved: realDataGateOpen(this.config),
      connection: conn && {
        status: conn.status, sharedDriveId: conn.sharedDriveId, sharedDriveName: conn.sharedDriveName, rootFolderName: conn.rootFolderName,
        rootFolderUrl: `https://drive.google.com/drive/folders/${conn.rootFolderId}`, serviceAccountEmail: conn.serviceAccountEmail,
        folderTemplate: conn.folderTemplate, papersFolderName: conn.papersFolderName, connectedAt: conn.connectedAt,
        disconnectedAt: conn.disconnectedAt, lastChangesCheckAt: conn.lastChangesCheckAt, lastReconciledAt: conn.lastReconciledAt,
      },
      totals: {
        spreadsheets: sheets, rowsSynchronised: rows, collaborators, campSelectionsRecorded: camps,
        spreadsheetsByStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
        lastSuccessfulSync: lastSynced._max.lastSyncedAt,
        papersCopied: papers.COPIED ?? 0, papersAwaitingCopy: (papers.PENDING ?? 0) + (papers.COPYING ?? 0), papersFailed: papers.FAILED ?? 0, papersSkipped: papers.SKIPPED ?? 0,
        spreadsheetsAwaitingSync: dirty, pendingChanges: changes.PENDING ?? 0, failedChanges: changes.FAILED ?? 0, openConflicts: changes.CONFLICT ?? 0,
        appliedChanges: changes.APPLIED ?? 0, proposedChanges: changes.PROPOSED ?? 0, refusedChanges: (changes.REJECTED ?? 0) + (changes.REVERTED ?? 0),
        lastFailedSync, lastReconciliation: conn?.lastReconciledAt ?? null,
        pendingMarkRequests: await this.prisma.markChangeRequest.count({ where: { source: 'GOOGLE_SHEET', status: 'PENDING' } }),
        pendingStudentRequests: await this.prisma.studentChangeRequest.count({ where: { status: 'PENDING' } }),
      },
    };
  }

  // ── Connection ────────────────────────────────────────────────────────────────────────────────────────────────

  async connect(dto: { sharedDriveId: string; rootFolderName?: string; folderTemplate?: string; papersFolderName?: string }, user: AuthUser) {
    const google = this.client.get();
    const driveId = dto.sharedDriveId.trim();
    let drive: { id: string; name: string };
    try {
      drive = await google.getSharedDrive(driveId);
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 403)) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'SHARED_DRIVE_NOT_ACCESSIBLE',
          `The service account ${google.serviceAccountEmail()} cannot open this Shared Drive. Add it to the Shared Drive as a Content manager, check the id, and try again.`);
      }
      throw err.google(e);
    }
    const rootName = pathSegments(dto.rootFolderName ?? 'ROF LMS')[0] ?? 'ROF LMS';
    const template = dto.folderTemplate?.trim() || '{year} Olympiad/{programme}/{round}';
    if (!pathSegments(template).length) throw new AppError(HttpStatus.BAD_REQUEST, 'FOLDER_TEMPLATE_INVALID', 'The folder template needs at least one folder name.');
    const papers = pathSegments(dto.papersFolderName ?? 'Student Papers')[0] ?? 'Student Papers';
    let rootId: string;
    try {
      rootId = (await google.findFolder(drive.id, drive.id, rootName))?.id ?? (await google.createFolder(drive.id, drive.id, rootName)).id;
    } catch (e) { throw err.google(e); }
    const token = await google.getStartPageToken(drive.id).catch(() => null);
    const data = {
      status: 'CONNECTED' as const, sharedDriveId: drive.id, sharedDriveName: drive.name, rootFolderId: rootId, rootFolderName: rootName,
      serviceAccountEmail: google.serviceAccountEmail(), folderTemplate: template, papersFolderName: papers, changesPageToken: token,
      connectedById: user.id, connectedAt: new Date(), disconnectedAt: null, disconnectedById: null,
    };
    const previous = await this.prisma.googleWorkspaceConnection.findUnique({ where: { id: 'default' }, select: { sharedDriveId: true } });
    // A spreadsheet belongs to the Shared Drive its round folder is in (GoogleDriveFolder.sharedDriveId).
    const folders = (await this.prisma.googleDriveFolder.findMany({ where: { sharedDriveId: drive.id }, select: { driveFolderId: true } })).map((f) => f.driveFolderId);
    const [, stopped, resumed] = await this.prisma.$transaction([
      this.prisma.googleWorkspaceConnection.upsert({ where: { id: 'default' }, create: { id: 'default', ...data }, update: data }),
      // Spreadsheets of another Shared Drive are never synchronised or copied under this connection: they stay (or
      // become) DISCONNECTED. Their files, folders and collaborators' access in Drive are left exactly as they are.
      this.prisma.googleSheet.updateMany({
        where: { status: { in: ['ACTIVE', 'PAUSED', 'FAILED'] }, roundFolderId: { not: null, notIn: folders } },
        data: { status: 'DISCONNECTED' },
      }),
      // Only the spreadsheets of THIS Shared Drive that were disconnected become ACTIVE again (their files never moved).
      this.prisma.googleSheet.updateMany({
        where: { status: 'DISCONNECTED', spreadsheetId: { not: null }, roundFolderId: { in: folders } },
        data: { status: 'ACTIVE' },
      }),
    ]);
    await this.audit.log({
      ...this.actor(user), action: 'GOOGLE_WORKSPACE_CONNECTED', entity: 'GoogleWorkspaceConnection', entityId: 'default',
      metadata: { sharedDriveId: drive.id, sharedDriveName: drive.name, rootFolderName: rootName, folderTemplate: template, previousSharedDriveId: previous?.sharedDriveId ?? null, spreadsheetsResumed: resumed.count, spreadsheetsOfOtherDrivesDisconnected: stopped.count },
    });
    return this.overview();
  }

  /**
   * Disconnect safely: synchronisation and copying stop (sheets DISCONNECTED); nothing in Drive is deleted. With
   * revokeAccess, every collaborator's access to spreadsheets and papers folders is removed as well.
   */
  async disconnect(revokeAccess: boolean, user: AuthUser) {
    const conn = await this.writer.connection();
    let revoked = 0;
    if (revokeAccess) {
      const collabs = await this.prisma.googleSheetCollaborator.findMany({ where: { status: 'ACTIVE' }, include: { sheet: true } });
      for (const c of collabs) { await this.revoke(c, c.sheet); revoked++; }
    }
    await this.prisma.$transaction([
      this.prisma.googleWorkspaceConnection.update({ where: { id: 'default' }, data: { status: 'DISCONNECTED', disconnectedAt: new Date(), disconnectedById: user.id } }),
      this.prisma.googleSheet.updateMany({ where: { status: { in: ['ACTIVE', 'PAUSED', 'GENERATING', 'FAILED'] } }, data: { status: 'DISCONNECTED' } }),
    ]);
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_WORKSPACE_DISCONNECTED', entity: 'GoogleWorkspaceConnection', entityId: 'default', metadata: { sharedDriveId: conn.sharedDriveId, revokeAccess, collaboratorsRevoked: revoked } });
    return this.overview();
  }

  // ── Spreadsheets ──────────────────────────────────────────────────────────────────────────────────────────────

  private sheetView(s: Prisma.GoogleSheetGetPayload<{ include: { test: { select: { title: true; status: true } }; discipline: { select: { id: true; name: true } }; _count: { select: { collaborators: { where: { status: 'ACTIVE' } } } } } }>) {
    const layout = Array.isArray(s.layout) ? (s.layout as Array<{ group: string }>) : [];
    return {
      id: s.id, title: s.title, status: s.status, year: s.year, round: s.roundLabel,
      test: { id: s.testId, title: s.test.title, status: s.test.status }, programme: s.discipline,
      spreadsheetId: s.spreadsheetId, spreadsheetUrl: s.spreadsheetUrl,
      roundFolderUrl: s.roundFolderId ? `https://drive.google.com/drive/folders/${s.roundFolderId}` : null,
      papersFolderUrl: s.papersFolderId ? `https://drive.google.com/drive/folders/${s.papersFolderId}` : null,
      questions: layout.filter((c) => c.group === 'MARKS').length, rows: s.rowCount,
      editableGroups: { ...DEFAULT_EDITABLE_GROUPS, ...((s.editableGroups ?? {}) as Record<string, boolean>) },
      collaborators: s._count.collaborators, lastError: s.lastError,
      createdAt: s.createdAt, generatedAt: s.generatedAt, lastSyncedAt: s.lastSyncedAt, lastReconciledAt: s.lastReconciledAt,
    };
  }

  private readonly sheetInclude = {
    test: { select: { title: true, status: true } }, discipline: { select: { id: true, name: true } },
    _count: { select: { collaborators: { where: { status: 'ACTIVE' as const } } } },
  };

  async listSheets(f: { programmeId?: string; status?: string }) {
    const rows = await this.prisma.googleSheet.findMany({
      where: { ...(f.programmeId && { disciplineId: f.programmeId }), ...(f.status && { status: f.status as never }) },
      include: this.sheetInclude, orderBy: [{ year: 'desc' }, { createdAt: 'desc' }], take: 500,
    });
    return rows.map((s) => this.sheetView(s));
  }

  async getSheet(id: string) {
    const s = await this.prisma.googleSheet.findUnique({ where: { id }, include: this.sheetInclude });
    if (!s) throw err.sheet();
    return this.sheetView(s);
  }

  /** Tests a spreadsheet can be made for: published tests of a programme with their question count and submissions. */
  async candidateTests(programmeId?: string) {
    const tests = await this.prisma.test.findMany({
      where: { status: 'PUBLISHED', archivedAt: null, ...(programmeId && { disciplineId: programmeId }) },
      select: { id: true, title: true, division: true, opensAt: true, closesAt: true, maxMarks: true, discipline: { select: { id: true, name: true } }, _count: { select: { questions: true, submissions: { where: { versionCount: { gt: 0 } } } } } },
      orderBy: [{ opensAt: 'desc' }], take: 300,
    });
    return tests.map((t) => ({
      id: t.id, title: t.title, level: t.division, opensAt: t.opensAt, closesAt: t.closesAt, maxMarks: t.maxMarks, programme: t.discipline,
      questions: t._count.questions, submissions: t._count.submissions,
    }));
  }

  async createSheet(dto: { testId: string; year: number; roundLabel: string; title?: string }, user: AuthUser) {
    assertRealDataGate(this.config);
    await this.writer.connection();
    const test = await this.prisma.test.findUnique({ where: { id: dto.testId }, select: { id: true, title: true, status: true, disciplineId: true, discipline: { select: { name: true } }, _count: { select: { questions: true } } } });
    if (!test) throw new AppError(HttpStatus.NOT_FOUND, 'TEST_NOT_FOUND', 'This examination does not exist. Choose another one.');
    if (test.status !== 'PUBLISHED') throw new AppError(HttpStatus.CONFLICT, 'TEST_NOT_PUBLISHED', 'Spreadsheets are made for published examinations only. Publish the examination first.');
    if (!test._count.questions) throw new AppError(HttpStatus.CONFLICT, 'TEST_HAS_NO_QUESTIONS', 'This examination has no questions yet, so it has no mark columns. Add its questions first.');
    const round = dto.roundLabel.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!round) throw new AppError(HttpStatus.BAD_REQUEST, 'ROUND_REQUIRED', 'Enter the examination round (for example "Round 3").');
    const title = (dto.title?.trim() || `${test.discipline.name} ${round} ${dto.year} - Student Records`).slice(0, 150);
    let sheet;
    try {
      sheet = await this.prisma.googleSheet.create({
        data: { testId: test.id, disciplineId: test.disciplineId, year: dto.year, roundLabel: round, title, editableGroups: DEFAULT_EDITABLE_GROUPS, createdById: user.id, status: 'GENERATING' },
      });
    } catch {
      throw new AppError(HttpStatus.CONFLICT, 'SHEET_EXISTS', `A spreadsheet for this examination, ${dto.year} and "${round}" exists already. Open it, or choose another round.`);
    }
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_SHEET_CREATED', entity: 'GoogleSheet', entityId: sheet.id, metadata: { testId: test.id, year: dto.year, round, title } });
    this.writer.start(sheet.id, user);
    return this.getSheet(sheet.id);
  }

  /** Generate again (after a failure, or after the examination's questions changed). */
  async regenerate(id: string, user: AuthUser) {
    assertRealDataGate(this.config);
    const s = await this.prisma.googleSheet.findUnique({ where: { id } });
    if (!s) throw err.sheet();
    if (s.status === 'DISCONNECTED') throw new AppError(HttpStatus.CONFLICT, 'GOOGLE_NOT_CONNECTED', 'Google Workspace is disconnected. Connect it again first.');
    if (s.status === 'GENERATING') return this.getSheet(id);
    // Edits made in the spreadsheet since the last synchronisation are read first, so regenerating never loses them.
    if (s.status === 'ACTIVE') {
      const r = await this.sync.syncSheet(id, 'MANUAL').catch(() => null);
      if (r && r.status === 'FAILED' && !/questions changed|header row/.test(r.error ?? '')) {
        throw new AppError(HttpStatus.CONFLICT, 'SYNC_BEFORE_REGENERATE_FAILED', `The spreadsheet could not be read before regenerating (${r.error}). Nothing was changed; try again.`);
      }
    }
    await this.prisma.googleSheet.update({ where: { id }, data: { status: 'GENERATING', lastError: null } });
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_SHEET_REGENERATE', entity: 'GoogleSheet', entityId: id, metadata: { previousStatus: s.status } });
    this.writer.start(id, user);
    return this.getSheet(id);
  }

  async setEditableGroups(id: string, groups: Partial<Record<EditableGroup, boolean>>, user: AuthUser) {
    const s = await this.prisma.googleSheet.findUnique({ where: { id } });
    if (!s) throw err.sheet();
    const before = { ...DEFAULT_EDITABLE_GROUPS, ...((s.editableGroups ?? {}) as Record<string, boolean>) };
    const after = { ...before };
    for (const g of COLUMN_GROUPS) if (typeof groups[g] === 'boolean') after[g] = groups[g]!;
    await this.prisma.googleSheet.update({ where: { id }, data: { editableGroups: after } });
    if (s.status === 'ACTIVE' || s.status === 'PAUSED') await this.writer.applyProtections(id).catch((e) => { throw err.google(e); });
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_SHEET_COLUMNS_CHANGED', entity: 'GoogleSheet', entityId: id, metadata: { from: before, to: after } });
    return this.getSheet(id);
  }

  async setStatus(id: string, status: 'ACTIVE' | 'PAUSED', user: AuthUser) {
    const s = await this.prisma.googleSheet.findUnique({ where: { id } });
    if (!s) throw err.sheet();
    if (!['ACTIVE', 'PAUSED'].includes(s.status)) throw new AppError(HttpStatus.CONFLICT, 'SHEET_NOT_READY', `This spreadsheet is ${s.status.toLowerCase()}; only an active or paused spreadsheet can be paused or resumed.`);
    if (s.status !== status) {
      await this.prisma.googleSheet.update({ where: { id }, data: { status } });
      await this.audit.log({ ...this.actor(user), action: status === 'PAUSED' ? 'GOOGLE_SHEET_PAUSED' : 'GOOGLE_SHEET_RESUMED', entity: 'GoogleSheet', entityId: id, metadata: {} });
    }
    return this.getSheet(id);
  }

  // ── Collaborators ─────────────────────────────────────────────────────────────────────────────────────────────

  private collaboratorView(c: { id: string; email: string; role: string; groups: string[]; status: string; lastError: string | null; createdAt: Date; removedAt: Date | null }) {
    return { id: c.id, email: c.email, role: c.role, groups: c.groups, status: c.status, lastError: c.lastError, addedAt: c.createdAt, removedAt: c.removedAt };
  }

  async listCollaborators(sheetId: string) {
    if (!(await this.prisma.googleSheet.count({ where: { id: sheetId } }))) throw err.sheet();
    const rows = await this.prisma.googleSheetCollaborator.findMany({ where: { sheetId }, orderBy: [{ status: 'asc' }, { email: 'asc' }] });
    return rows.map((c) => this.collaboratorView(c));
  }

  private async readySheet(sheetId: string) {
    const s = await this.prisma.googleSheet.findUnique({ where: { id: sheetId } });
    if (!s) throw err.sheet();
    if (!s.spreadsheetId || !['ACTIVE', 'PAUSED'].includes(s.status)) {
      throw new AppError(HttpStatus.CONFLICT, 'SHEET_NOT_READY', 'This spreadsheet is not ready yet (still generating, failed or disconnected). Collaborators can be added once it is active.');
    }
    return s;
  }

  private normaliseGroups(role: string, groups: string[] | undefined): EditableGroup[] {
    if (role !== 'EDITOR') return [];
    const out = [...new Set((groups ?? []).map((g) => g.toUpperCase()))];
    const bad = out.filter((g) => !(COLUMN_GROUPS as readonly string[]).includes(g));
    if (bad.length) throw new AppError(HttpStatus.BAD_REQUEST, 'GROUP_INVALID', `Unknown column group(s): ${bad.join(', ')}. Choose from ${COLUMN_GROUPS.join(', ')}.`);
    return out as EditableGroup[];
  }

  async addCollaborator(sheetId: string, dto: { email: string; role: 'VIEWER' | 'COMMENTER' | 'EDITOR'; groups?: string[]; notify?: boolean; message?: string }, user: AuthUser) {
    assertRealDataGate(this.config);
    const sheet = await this.readySheet(sheetId);
    const email = dto.email.trim().toLowerCase();
    if (!EMAIL.test(email)) throw new AppError(HttpStatus.BAD_REQUEST, 'EMAIL_INVALID', 'Enter the collaborator\'s Google account e-mail address.');
    const groups = this.normaliseGroups(dto.role, dto.groups);
    const existing = await this.prisma.googleSheetCollaborator.findUnique({ where: { sheetId_email: { sheetId, email } } });
    if (existing && existing.status === 'ACTIVE') throw new AppError(HttpStatus.CONFLICT, 'COLLABORATOR_EXISTS', 'This person already has access to this spreadsheet. Change their access instead.');
    const google = this.client.get();
    let drivePermissionId: string, papersPermissionId: string | null = null;
    try {
      drivePermissionId = await google.addPermission(sheet.spreadsheetId!, email, DRIVE_ROLE[dto.role], dto.notify ?? true, dto.message);
      if (sheet.papersFolderId) papersPermissionId = await google.addPermission(sheet.papersFolderId, email, 'reader', false);
    } catch (e) { throw err.google(e); }
    const data = { role: dto.role, groups, status: 'ACTIVE' as const, drivePermissionId, papersPermissionId, lastError: null, addedById: user.id, removedAt: null, removedById: null };
    const c = existing
      ? await this.prisma.googleSheetCollaborator.update({ where: { id: existing.id }, data })
      : await this.prisma.googleSheetCollaborator.create({ data: { sheetId, email, ...data } });
    await this.writer.applyProtections(sheetId).catch(async (e) => {
      await this.prisma.googleSheetCollaborator.update({ where: { id: c.id }, data: { lastError: `Column protection not updated: ${sanitiseError(e)}` } });
    });
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_SHEET_COLLABORATOR_ADDED', entity: 'GoogleSheet', entityId: sheetId, metadata: { email, role: dto.role, groups } });
    return this.collaboratorView(await this.prisma.googleSheetCollaborator.findUniqueOrThrow({ where: { id: c.id } }));
  }

  async updateCollaborator(sheetId: string, id: string, dto: { role?: 'VIEWER' | 'COMMENTER' | 'EDITOR'; groups?: string[] }, user: AuthUser) {
    const sheet = await this.readySheet(sheetId);
    const c = await this.prisma.googleSheetCollaborator.findFirst({ where: { id, sheetId, status: 'ACTIVE' } });
    if (!c) throw err.collaborator();
    const role = dto.role ?? c.role;
    const groups = this.normaliseGroups(role, dto.groups ?? c.groups);
    let drivePermissionId = c.drivePermissionId;
    if (role !== c.role) {
      const google = this.client.get();
      try {
        if (c.drivePermissionId) await google.removePermission(sheet.spreadsheetId!, c.drivePermissionId);
        drivePermissionId = await google.addPermission(sheet.spreadsheetId!, c.email, DRIVE_ROLE[role], false);
      } catch (e) { throw err.google(e); }
    }
    await this.prisma.googleSheetCollaborator.update({ where: { id }, data: { role, groups, drivePermissionId } });
    await this.writer.applyProtections(sheetId).catch((e) => { throw err.google(e); });
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_SHEET_COLLABORATOR_CHANGED', entity: 'GoogleSheet', entityId: sheetId, metadata: { email: c.email, from: { role: c.role, groups: c.groups }, to: { role, groups } } });
    return this.collaboratorView(await this.prisma.googleSheetCollaborator.findUniqueOrThrow({ where: { id } }));
  }

  private async revoke(c: { id: string; drivePermissionId: string | null; papersPermissionId: string | null }, sheet: { spreadsheetId: string | null; papersFolderId: string | null }) {
    const google = this.client.get();
    if (sheet.spreadsheetId && c.drivePermissionId) await google.removePermission(sheet.spreadsheetId, c.drivePermissionId);
    if (sheet.papersFolderId && c.papersPermissionId) await google.removePermission(sheet.papersFolderId, c.papersPermissionId);
    await this.prisma.googleSheetCollaborator.update({ where: { id: c.id }, data: { status: 'REMOVED', removedAt: new Date(), drivePermissionId: null, papersPermissionId: null } });
  }

  async removeCollaborator(sheetId: string, id: string, user: AuthUser) {
    const sheet = await this.prisma.googleSheet.findUnique({ where: { id: sheetId } });
    if (!sheet) throw err.sheet();
    const c = await this.prisma.googleSheetCollaborator.findFirst({ where: { id, sheetId, status: 'ACTIVE' } });
    if (!c) throw err.collaborator();
    try { await this.revoke(c, sheet); } catch (e) { throw err.google(e); }
    await this.prisma.googleSheetCollaborator.update({ where: { id }, data: { removedById: user.id } });
    if (sheet.status === 'ACTIVE' || sheet.status === 'PAUSED') await this.writer.applyProtections(sheetId).catch(() => undefined);
    await this.audit.log({ ...this.actor(user), action: 'GOOGLE_SHEET_COLLABORATOR_REMOVED', entity: 'GoogleSheet', entityId: sheetId, metadata: { email: c.email } });
    return this.listCollaborators(sheetId);
  }
}
