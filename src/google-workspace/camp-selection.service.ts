/**
 * The six-stage camp selection and the administrative remarks of a submitted paper (owner decision 3, 2026-12-01):
 * NOT_ASSESSED → SUSPECTED_CANDIDATE → RECOMMENDED → SELECTED → CONFIRMED, or NOT_SELECTED. Separate from the existing
 * "Coming to Camp" and "Suspected to Cheat" flags (SubmissionFlag), which stay as they are. It never changes a mark, a
 * total or a result, and nobody is selected automatically from marks.
 *
 * Written from the LMS (staff who may record a paper's flags — SubmissionFlagsService.mayFlag) or from a spreadsheet
 * (the synchronisation). Concurrency: `version` (+1 on every change); a writer that read version n and finds another
 * version under the paper's row lock is refused (CONFLICT) instead of overwriting. Every change is audited
 * (CAMP_SELECTION_CHANGED: field, from, to, via, who when verifiable).
 */
import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { SubmissionFlagsService } from '../marks-reports/submission-flags.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CAMP_LABEL, cleanText, type CampStatus } from './sheet-layout.js';

export interface CampChange { status?: CampStatus; selectionRemarks?: string | null; remarks?: string | null }
export interface CampActor { userId: string | null; role: string; via: 'LMS' | 'GOOGLE_SHEET'; label: string; sheetId?: string }
export type CampOutcome = 'APPLIED' | 'UNCHANGED' | 'CONFLICT';

const SELECTED_STAGES = new Set<CampStatus>(['SELECTED', 'CONFIRMED']);
const person = (u: { firstName: string; lastName: string; username: string } | null) => (u ? `${u.firstName} ${u.lastName}`.trim() || u.username : null);

@Injectable()
export class CampSelectionService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly flags: SubmissionFlagsService) {}

  /** Current versions by paper (0 = nothing recorded yet). */
  async versions(submissionIds: string[]): Promise<Map<string, number>> {
    const rows = submissionIds.length ? await this.prisma.submissionCampSelection.findMany({ where: { submissionId: { in: submissionIds } }, select: { submissionId: true, version: true } }) : [];
    const m = new Map(submissionIds.map((id) => [id, 0]));
    for (const r of rows) m.set(r.submissionId, r.version);
    return m;
  }

  /**
   * Apply a change under the paper's row lock. expectedVersion null: no concurrency check (an administrator resolving
   * a conflict on purpose).
   */
  async apply(submissionId: string, change: CampChange, expectedVersion: number | null, actor: CampActor): Promise<{ outcome: CampOutcome; version: number }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "TestSubmission" WHERE "id" = ${submissionId} FOR UPDATE`;
      const cur = await tx.submissionCampSelection.findUnique({ where: { submissionId } });
      const version = cur?.version ?? 0;
      if (expectedVersion !== null && version !== expectedVersion) return { outcome: 'CONFLICT' as const, version };
      const before = { status: (cur?.status ?? 'NOT_ASSESSED') as CampStatus, selectionRemarks: cur?.selectionRemarks ?? null, remarks: cur?.remarks ?? null };
      const after = {
        status: change.status ?? before.status,
        selectionRemarks: change.selectionRemarks === undefined ? before.selectionRemarks : (cleanText(change.selectionRemarks ?? '') || null),
        remarks: change.remarks === undefined ? before.remarks : (cleanText(change.remarks ?? '') || null),
      };
      const fields = (['status', 'selectionRemarks', 'remarks'] as const).filter((f) => before[f] !== after[f]);
      if (!fields.length) return { outcome: 'UNCHANGED' as const, version };
      const selectionDate = SELECTED_STAGES.has(after.status) ? (cur?.selectionDate ?? new Date()) : null;
      const data = {
        ...after, selectionDate, version: version + 1, updatedById: actor.userId, updatedVia: actor.via, updatedByLabel: actor.label,
      };
      await tx.submissionCampSelection.upsert({ where: { submissionId }, create: { submissionId, ...data }, update: data });
      await this.audit.logMany(fields.map((f) => ({
        actorId: actor.userId, actorRole: actor.role, action: 'CAMP_SELECTION_CHANGED', entity: 'TestSubmission', entityId: submissionId,
        metadata: { field: f, from: before[f], to: after[f], via: actor.via, editor: actor.label, ...(actor.sheetId && { sheetId: actor.sheetId }) },
      })), tx);
      return { outcome: 'APPLIED' as const, version: version + 1 };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  // ── LMS routes ────────────────────────────────────────────────────────────────────────────────────────────────

  private async paper(submissionId: string, user: AuthUser) {
    const s = await this.prisma.testSubmission.findUnique({ where: { id: submissionId }, select: { id: true, publicCode: true, testId: true, versionCount: true, test: { select: { disciplineId: true } } } });
    if (!s || s.versionCount === 0) throw new AppError(HttpStatus.NOT_FOUND, 'SUBMISSION_NOT_FOUND', 'This paper does not exist (it may have been moved). Reload the page.');
    if (!(await this.flags.mayFlag(user, s.test.disciplineId))) {
      throw new AppError(HttpStatus.FORBIDDEN, 'CAMP_SELECTION_FORBIDDEN', 'You can only record camp selection for papers of the subjects you head, coach or mark.');
    }
    return s;
  }

  async view(submissionId: string, user: AuthUser) {
    const s = await this.paper(submissionId, user);
    const cur = await this.prisma.submissionCampSelection.findUnique({ where: { submissionId } });
    const log = await this.prisma.auditLog.findMany({
      where: { action: 'CAMP_SELECTION_CHANGED', entity: 'TestSubmission', entityId: submissionId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
      select: { id: true, createdAt: true, actorId: true, metadata: true },
    });
    const actors = await this.prisma.user.findMany({ where: { id: { in: [...new Set(log.map((l) => l.actorId).filter((x): x is string => !!x))] } }, select: { id: true, firstName: true, lastName: true, username: true } });
    const byId = new Map(actors.map((a) => [a.id, a]));
    const status = (cur?.status ?? 'NOT_ASSESSED') as CampStatus;
    return {
      submissionId, paperCode: s.publicCode, status, statusLabel: CAMP_LABEL[status], selectionRemarks: cur?.selectionRemarks ?? null,
      selectionDate: cur?.selectionDate ?? null, remarks: cur?.remarks ?? null, version: cur?.version ?? 0,
      updatedVia: cur?.updatedVia ?? null, updatedBy: cur?.updatedByLabel ?? null, updatedAt: cur?.updatedAt ?? null,
      history: log.map((l) => {
        const m = (l.metadata ?? {}) as Record<string, unknown>;
        return { id: l.id, at: l.createdAt, field: m.field, from: m.from, to: m.to, via: m.via, by: person(l.actorId ? byId.get(l.actorId) ?? null : null) ?? m.editor ?? null };
      }),
    };
  }

  async update(submissionId: string, dto: CampChange & { expectedVersion?: number }, user: AuthUser) {
    const s = await this.paper(submissionId, user);
    if (dto.status === undefined && dto.selectionRemarks === undefined && dto.remarks === undefined) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_CHANGE', 'Choose a camp status or change the remarks before saving.');
    }
    const who = await this.prisma.user.findUnique({ where: { id: user.id }, select: { firstName: true, lastName: true, username: true } });
    const r = await this.apply(submissionId, dto, dto.expectedVersion ?? null, { userId: user.id, role: user.role, via: 'LMS', label: person(who) ?? user.username });
    if (r.outcome === 'CONFLICT') {
      throw new AppError(HttpStatus.CONFLICT, 'CAMP_SELECTION_CHANGED_CONCURRENTLY', 'Someone else changed this camp selection in the meantime (perhaps in a spreadsheet). Reload it and try again.');
    }
    // The spreadsheets of this examination show it at their next synchronisation.
    if (r.outcome === 'APPLIED') await this.prisma.googleSheet.updateMany({ where: { testId: s.testId, status: 'ACTIVE' }, data: { dirtyAt: new Date() } });
    return this.view(submissionId, user);
  }
}
