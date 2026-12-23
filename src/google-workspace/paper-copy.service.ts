/**
 * Working copies of submitted papers in Google Drive (stage 2). For every paper of a spreadsheet's examination, the
 * CURRENT submission version is merged into one PDF (paper-pdf.ts) and uploaded to that round's papers folder as
 * "<public code> v<version>.pdf"; the spreadsheet's Paper link then opens it.
 *
 * The original paper is only READ (StorageService.read): never moved, changed, replaced or deleted. Each copy is a
 * GoogleDrivePaperCopy row that names its origin (submission, version, page files, their SHA-256) and its Drive file.
 *
 *   discover    one PENDING row per current version not yet copied (unique per sheet and version: never twice);
 *   copy        claims a row (PENDING / due FAILED → COPYING, one conditional update: concurrent runs copy once), finds
 *               a file a crashed run already uploaded (appProperties) or uploads the PDF, records it, supersedes the
 *               older version's copy (kept in Drive, "SUPERSEDED"), refreshes the link in the sheet;
 *   failures    FAILED with the reason and an exponential backoff, at most MAX_ATTEMPTS automatic attempts; papers whose
 *               pages cannot be combined are SKIPPED with the reason; a Super Administrator can retry either;
 *   sweep       the worker (WORKERS_ENABLED pattern, every 2 minutes): new versions are copied automatically;
 *   reconcile   checks every recorded Drive file still exists (copies again if not) and rewrites the links.
 */
import { NOT_ARCHIVED } from '../users/not-archived.js';
import { createHash } from 'node:crypto';

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { StorageService } from '../common/storage/storage.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GoogleClient } from './google-client.js';
import { assertRealDataGate, googleWorkspaceEnabled, realDataGateOpen } from './google-config.js';
import { UnsupportedPagesError, buildPaperPdf } from './paper-pdf.js';
import { hyperlink } from './sheet-layout.js';
import { SheetWriterService, sanitiseError } from './sheet-writer.service.js';

export const MAX_ATTEMPTS = 6;
const LEASE_MS = 15 * 60_000;
const SWEEP_BATCH = 20;
const MAX_PDF_BYTES = 80 * 1024 * 1024;
const backoff = (attempts: number) => Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;

@Injectable()
export class PaperCopyService {
  private readonly logger = new Logger(PaperCopyService.name);
  private sweeping = false;
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService, private readonly client: GoogleClient, private readonly storage: StorageService,
    private readonly writer: SheetWriterService, private readonly audit: AuditService, private readonly config: ConfigService,
  ) {}

  private track<T>(p: Promise<T>): void {
    const settled = p.then(() => undefined, (e) => this.logger.error(`Paper copying failed: ${sanitiseError(e)}`));
    this.running.add(settled);
    void settled.finally(() => this.running.delete(settled));
  }

  /** Resolves when every background copy started so far has finished (tests). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled(this.running);
  }

  private async activeSheet(sheetId: string) {
    const sheet = await this.prisma.googleSheet.findUnique({ where: { id: sheetId } });
    if (!sheet) throw new AppError(HttpStatus.NOT_FOUND, 'SHEET_NOT_FOUND', 'This spreadsheet is not known to the LMS (it may have been removed). Reload the page.');
    return sheet;
  }

  // ── Discover ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** Record one PENDING copy for each paper's current version not yet recorded. Returns how many were added. */
  async discover(sheetId: string): Promise<number> {
    const sheet = await this.activeSheet(sheetId);
    if (sheet.status !== 'ACTIVE' || !sheet.papersFolderId) return 0;
    const subs = await this.prisma.testSubmission.findMany({
      where: { testId: sheet.testId, versionCount: { gt: 0 }, currentVersionId: { not: null }, student: NOT_ARCHIVED }, // never an archived account
      select: { id: true, publicCode: true, currentVersionId: true, currentVersion: { select: { number: true, typedAnswer: true } } },
    });
    if (!subs.length) return 0;
    const known = new Set((await this.prisma.googleDrivePaperCopy.findMany({
      where: { sheetId, versionId: { in: subs.map((s) => s.currentVersionId!) } }, select: { versionId: true },
    })).map((c) => c.versionId));
    const fresh = subs.filter((s) => !known.has(s.currentVersionId!));
    if (!fresh.length) return 0;
    const pages = await this.prisma.testAnswerPage.findMany({
      where: { versionId: { in: fresh.map((s) => s.currentVersionId!) } },
      select: { versionId: true, pageNumber: true, fileId: true, file: { select: { sha256: true } } }, orderBy: { pageNumber: 'asc' },
    });
    const byVersion = new Map<string, typeof pages>();
    for (const p of pages) byVersion.set(p.versionId!, [...(byVersion.get(p.versionId!) ?? []), p]);
    const { count } = await this.prisma.googleDrivePaperCopy.createMany({
      skipDuplicates: true,
      data: fresh.map((s) => {
        const ps = byVersion.get(s.currentVersionId!) ?? [];
        const source = createHash('sha256').update(ps.map((p) => `${p.pageNumber}:${p.file.sha256}`).join('|')).update('\n').update(s.currentVersion?.typedAnswer ?? '').digest('hex');
        return {
          sheetId, submissionId: s.id, versionId: s.currentVersionId!, versionNumber: s.currentVersion?.number ?? 1, publicCode: s.publicCode,
          pageFileIds: ps.map((p) => p.fileId), sourceSha256: source, status: 'PENDING' as const, nextAttemptAt: new Date(),
        };
      }),
    });
    return count;
  }

  // ── Copy one ──────────────────────────────────────────────────────────────────────────────────────────────────

  async copy(copyId: string): Promise<'COPIED' | 'FAILED' | 'SKIPPED' | 'BUSY'> {
    const now = new Date();
    const claim = await this.prisma.googleDrivePaperCopy.updateMany({
      where: { id: copyId, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'COPYING', attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    });
    if (!claim.count) return 'BUSY';
    const copy = await this.prisma.googleDrivePaperCopy.findUniqueOrThrow({ where: { id: copyId }, include: { sheet: true } });
    try {
      assertRealDataGate(this.config);
      const conn = await this.writer.connection();
      if (copy.sheet.status !== 'ACTIVE' || !copy.sheet.papersFolderId) throw new Error(`The spreadsheet is ${copy.sheet.status.toLowerCase()}; papers are copied for active spreadsheets only.`);

      // The same source already copied for this paper (e.g. a version re-recorded unchanged): reuse that Drive file.
      const twin = await this.prisma.googleDrivePaperCopy.findFirst({
        where: { sheetId: copy.sheetId, submissionId: copy.submissionId, sourceSha256: copy.sourceSha256, status: { in: ['COPIED', 'SUPERSEDED'] }, driveFileId: { not: null }, id: { not: copy.id } },
      });
      const google = this.client.get();
      let driveFileId: string, driveUrl: string, pdfSha: string | null = null;
      const previous = twin ? null : await google.findFileByAppProperty(conn.sharedDriveId, 'rofPaperCopy', copy.id);
      if (twin) {
        driveFileId = twin.driveFileId!; driveUrl = twin.driveUrl!; pdfSha = twin.pdfSha256;
      } else if (previous) {
        driveFileId = previous.id; driveUrl = previous.webViewLink ?? `https://drive.google.com/file/d/${previous.id}/view`;
      } else {
        const version = await this.prisma.testSubmissionVersion.findUniqueOrThrow({ where: { id: copy.versionId }, select: { number: true, typedAnswer: true } });
        const pages = await this.prisma.testAnswerPage.findMany({
          where: { versionId: copy.versionId }, orderBy: { pageNumber: 'asc' },
          select: { pageNumber: true, file: { select: { storageKey: true, mimeType: true, sha256: true } } },
        });
        const data = [];
        for (const p of pages) {
          const bytes = await this.storage.read(p.file.storageKey);
          if (createHash('sha256').update(bytes).digest('hex') !== p.file.sha256) throw new Error(`Page ${p.pageNumber} does not match its recorded SHA-256; the original was not copied.`);
          data.push({ pageNumber: p.pageNumber, mimeType: p.file.mimeType, data: bytes });
        }
        const pdf = await buildPaperPdf({ publicCode: copy.publicCode, versionNumber: version.number, typedAnswer: version.typedAnswer, pages: data });
        if (pdf.length > MAX_PDF_BYTES) throw new Error(`The combined PDF is ${Math.round(pdf.length / 1048576)} MB, above the ${MAX_PDF_BYTES / 1048576} MB limit.`);
        pdfSha = createHash('sha256').update(pdf).digest('hex');
        const file = await google.uploadFile(conn.sharedDriveId, copy.sheet.papersFolderId, `${copy.publicCode} v${version.number}.pdf`, 'application/pdf', pdf, {
          rofPaperCopy: copy.id, rofSubmissionId: copy.submissionId, rofVersionId: copy.versionId,
        });
        driveFileId = file.id; driveUrl = file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`;
      }
      await this.prisma.$transaction([
        this.prisma.googleDrivePaperCopy.update({ where: { id: copy.id }, data: { status: 'COPIED', driveFileId, driveUrl, pdfSha256: pdfSha, copiedAt: new Date(), lastError: null, nextAttemptAt: null } }),
        // The older versions' copies stay in Drive (history) but no longer back the link.
        this.prisma.googleDrivePaperCopy.updateMany({
          where: { sheetId: copy.sheetId, submissionId: copy.submissionId, status: 'COPIED', versionNumber: { lt: copy.versionNumber }, id: { not: copy.id } },
          data: { status: 'SUPERSEDED' },
        }),
      ]);
      await this.audit.log({ actorId: null, actorRole: 'SYSTEM', action: 'GOOGLE_PAPER_COPIED', entity: 'GoogleDrivePaperCopy', entityId: copy.id, metadata: { sheetId: copy.sheetId, submissionId: copy.submissionId, versionNumber: copy.versionNumber, driveFileId, reused: !!(twin || previous) } });
      return 'COPIED';
    } catch (e) {
      if (e instanceof UnsupportedPagesError) {
        await this.prisma.googleDrivePaperCopy.update({ where: { id: copy.id }, data: { status: 'SKIPPED', lastError: e.message, nextAttemptAt: null } });
        return 'SKIPPED';
      }
      const attempts = copy.attempts;
      await this.prisma.googleDrivePaperCopy.update({
        where: { id: copy.id },
        data: { status: 'FAILED', lastError: sanitiseError(e), nextAttemptAt: attempts >= MAX_ATTEMPTS ? null : new Date(Date.now() + backoff(attempts)) },
      });
      return 'FAILED';
    }
  }

  // ── Links in the spreadsheet ─────────────────────────────────────────────────────────────────────────────────

  /** Write the Paper link of every row whose link changed (new copies, replaced versions, recopied files). */
  async refreshLinks(sheetId: string): Promise<number> {
    const sheet = await this.prisma.googleSheet.findUnique({ where: { id: sheetId } });
    if (!sheet || sheet.status !== 'ACTIVE') return 0;
    const links = await this.writer.paperLinks(sheetId);
    const rows = await this.prisma.googleSheetRow.findMany({ where: { sheetId } });
    const changed = rows
      .map((r) => {
        const base = (r.values ?? {}) as Record<string, string>;
        const url = links.get(r.submissionId);
        const text = url ? hyperlink(url) : '';
        return text === (base.paperLink ?? '') ? null : { submissionId: r.submissionId, studentId: r.studentId, texts: { paperLink: text }, baseline: base };
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    if (changed.length) await this.writer.pushRows(sheetId, changed);
    return changed.length;
  }

  // ── Running ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** Copy every due paper of one spreadsheet (all of them, or at most `limit`), then refresh its links. */
  async runSheet(sheetId: string, limit = Number.MAX_SAFE_INTEGER) {
    await this.discover(sheetId);
    const due = await this.prisma.googleDrivePaperCopy.findMany({
      where: { sheetId, OR: [{ status: 'PENDING' }, { status: 'FAILED', attempts: { lt: MAX_ATTEMPTS }, nextAttemptAt: { lte: new Date() } }] },
      orderBy: { createdAt: 'asc' }, take: Math.min(limit, 10_000), select: { id: true },
    });
    const result = { copied: 0, failed: 0, skipped: 0 };
    for (const { id } of due) {
      const r = await this.copy(id);
      if (r === 'COPIED') result.copied++; else if (r === 'FAILED') result.failed++; else if (r === 'SKIPPED') result.skipped++;
    }
    const links = await this.refreshLinks(sheetId).catch((e) => { this.logger.warn(`Paper links of ${sheetId} not refreshed: ${sanitiseError(e)}`); return 0; });
    return { ...result, linksUpdated: links };
  }

  @Interval('google-paper-copies', 120_000)
  async tick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.sweeping || !googleWorkspaceEnabled(this.config) || !realDataGateOpen(this.config)) return;
    this.sweeping = true;
    try {
      await this.sweep();
    } catch (e) {
      this.logger.error(`Paper copy sweep failed: ${sanitiseError(e)}`);
    } finally {
      this.sweeping = false;
    }
  }

  /** The worker: recover interrupted copies, then copy what is due on every active spreadsheet. */
  async sweep() {
    const conn = await this.prisma.googleWorkspaceConnection.findUnique({ where: { id: 'default' } });
    if (!conn || conn.status !== 'CONNECTED' || !this.client.configured()) return { sheets: 0 };
    await this.prisma.googleDrivePaperCopy.updateMany({
      where: { status: 'COPYING', nextAttemptAt: { lt: new Date() } },
      data: { status: 'FAILED', lastError: 'Interrupted while copying; retried automatically.', nextAttemptAt: new Date() },
    });
    const sheets = await this.prisma.googleSheet.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
    for (const s of sheets) await this.runSheet(s.id, SWEEP_BATCH);
    return { sheets: sheets.length };
  }

  // ── Super Administrator actions ──────────────────────────────────────────────────────────────────────────────

  async list(sheetId: string, status?: string) {
    await this.activeSheet(sheetId);
    const [rows, counts] = await Promise.all([
      this.prisma.googleDrivePaperCopy.findMany({
        where: { sheetId, ...(status && { status: status as never }) }, orderBy: [{ publicCode: 'asc' }, { versionNumber: 'desc' }], take: 2000,
      }),
      this.prisma.googleDrivePaperCopy.groupBy({ by: ['status'], where: { sheetId }, _count: { _all: true } }),
    ]);
    return {
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
      copies: rows.map((c) => ({
        id: c.id, submissionId: c.submissionId, paperCode: c.publicCode, version: c.versionNumber, status: c.status,
        driveUrl: c.driveUrl, attempts: c.attempts, lastError: c.lastError, nextAttemptAt: c.nextAttemptAt, copiedAt: c.copiedAt,
        originalPageFileIds: c.pageFileIds, sourceSha256: c.sourceSha256, pdfSha256: c.pdfSha256,
      })),
    };
  }

  /** Initial backfill (and any later catch-up): find every paper, copy in the background. */
  async backfill(sheetId: string, user: AuthUser) {
    assertRealDataGate(this.config);
    const sheet = await this.activeSheet(sheetId);
    if (sheet.status !== 'ACTIVE') throw new AppError(HttpStatus.CONFLICT, 'SHEET_NOT_READY', 'Papers are copied for active spreadsheets only. Resume or regenerate it first.');
    const added = await this.discover(sheetId);
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_PAPERS_BACKFILL', entity: 'GoogleSheet', entityId: sheetId, metadata: { newCopies: added } });
    this.track(this.runSheet(sheetId));
    return { added, ...(await this.list(sheetId)).counts };
  }

  async retry(copyId: string, user: AuthUser) {
    assertRealDataGate(this.config);
    const c = await this.prisma.googleDrivePaperCopy.findUnique({ where: { id: copyId } });
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'PAPER_COPY_NOT_FOUND', 'This paper copy is not recorded. Reload the page.');
    if (!['FAILED', 'SKIPPED'].includes(c.status)) throw new AppError(HttpStatus.CONFLICT, 'PAPER_COPY_NOT_RETRYABLE', `This copy is ${c.status.toLowerCase()}; only failed or skipped copies are retried.`);
    await this.prisma.googleDrivePaperCopy.update({ where: { id: copyId }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_PAPER_COPY_RETRIED', entity: 'GoogleDrivePaperCopy', entityId: copyId, metadata: { previousStatus: c.status } });
    this.track(this.copy(copyId).then(() => this.refreshLinks(c.sheetId)));
    return { id: copyId, status: 'PENDING' };
  }

  /** Check every recorded Drive copy still exists; copy again any that was deleted; rewrite the links. */
  async reconcile(sheetId: string, user: AuthUser) {
    assertRealDataGate(this.config);
    await this.activeSheet(sheetId);
    const google = this.client.get();
    const copied = await this.prisma.googleDrivePaperCopy.findMany({ where: { sheetId, status: 'COPIED' } });
    let missing = 0;
    for (const c of copied) {
      if (c.driveFileId && (await google.getFile(c.driveFileId))) continue;
      missing++;
      await this.prisma.googleDrivePaperCopy.update({
        where: { id: c.id },
        data: { status: 'PENDING', driveFileId: null, driveUrl: null, attempts: 0, nextAttemptAt: new Date(), lastError: 'The Drive copy was deleted or is no longer reachable; copied again.' },
      });
    }
    const run = await this.runSheet(sheetId);
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'GOOGLE_PAPERS_RECONCILED', entity: 'GoogleSheet', entityId: sheetId, metadata: { checked: copied.length, missing, ...run } });
    return { checked: copied.length, missing, ...run };
  }
}
