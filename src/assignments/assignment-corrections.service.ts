/**
 * Administrator corrections of a course assignment (owner 2026-11-29: "Administrators and Super Administrators edit a test
 * or assignment at any stage: before any submission, after some or all, after marking started or finished"). Coaches keep
 * their own rule (they edit DRAFT or REJECTED assignments only, AssignmentsService.update); this is the Administrators'.
 *
 * One change set — title, description, instructions, deadline, points, maximumMarks, allowResubmission,
 * maxResubmissions, allowLateSubmission, courseId, divisionId — two routes sharing one analysis:
 *   POST /admin/assignments/:id/corrections/preview → what changes, submissions, marking state, reviews rescaled; nothing
 *   written;
 *   POST /admin/assignments/:id/corrections → the same, then the change in one transaction.
 *
 * Students' work is never written (submissions, their files and dates). When the maximum changes after marking, each
 * mark is scaled proportionally (owner's rule, as for tests: whole marks, rounded half up, never above the new maximum);
 * the percentage results use is recomputed from it (so it stays the same up to rounding); every changed mark is recorded
 * in the audit entry with its review, old and new score. After submissions: a reason (3–500 characters) and
 * confirm: true. Audited ASSIGNMENT_CORRECTED and written to the assignment's history (AssignmentEvent UPDATED).
 * Administrators and Super Administrators only (403 ADMIN_ONLY). An archived assignment stays read-only (restore it).
 */
import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import { isAdmin } from '../common/access/roles.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Tx = Prisma.TransactionClient;

export interface AssignmentCorrectionChanges {
  title?: string; description?: string | null; instructions?: string; deadline?: string; points?: number; maximumMarks?: number;
  allowResubmission?: boolean; maxResubmissions?: number; allowLateSubmission?: boolean; courseId?: string; divisionId?: string;
}

const LABELS: Record<string, string> = {
  title: 'title', description: 'description', instructions: 'instructions', deadline: 'deadline', points: 'points',
  maximumMarks: 'maximum marks', allowResubmission: 'resubmission allowed', maxResubmissions: 'resubmissions allowed (number)',
  allowLateSubmission: 'late submission allowed', courseId: 'course', divisionId: 'level',
};

/** Proportional scaling (owner's rule): whole marks, rounded half up, never above the new maximum. */
export function scaleScore(score: number, from: number, to: number): number {
  if (from <= 0) return 0;
  return Math.min(to, Math.max(0, Math.floor((score * to) / from + 0.5)));
}

const adminOnly = () => new AppError(HttpStatus.FORBIDDEN, 'ADMIN_ONLY', 'Only an Administrator can make this change to an assignment.');

@Injectable()
export class AssignmentCorrectionsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async preview(id: string, c: AssignmentCorrectionChanges, user: AuthUser) {
    if (!isAdmin(user)) throw adminOnly();
    return this.prisma.$transaction(async (tx) => this.view(await this.plan(tx, id, c)));
  }

  async apply(id: string, req: AssignmentCorrectionChanges & { reason?: string; confirm?: boolean }, user: AuthUser) {
    if (!isAdmin(user)) throw adminOnly();
    const reason = req.reason?.trim() ?? '';
    await this.prisma.$transaction(async (tx) => {
      const p = await this.plan(tx, id, req);
      if (p.changes.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGES', 'Nothing to change.');
      if (p.submissions > 0) {
        if (reason.length < 3) throw new AppError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED', 'Students have already submitted to this assignment: give the reason for the change (at least 3 characters).');
        if (req.confirm !== true) throw new AppError(HttpStatus.CONFLICT, 'CONFIRMATION_REQUIRED', 'Students have already submitted to this assignment. Review what the change affects, then confirm it.', this.view(p));
      }
      await tx.assignment.update({ where: { id }, data: p.data });
      const rescaled: Array<{ reviewId: string; before: number; after: number }> = [];
      for (const r of p.reviews) {
        const after = scaleScore(r.score, p.oldMax, p.newMax);
        await tx.mentorReview.update({ where: { id: r.id }, data: { score: after, percentage: p.newMax > 0 ? Math.round((after / p.newMax) * 10000) / 100 : 0 } });
        rescaled.push({ reviewId: r.id, before: r.score, after });
      }
      await tx.assignmentEvent.create({ data: { assignmentId: id, type: 'UPDATED', actorId: user.id, note: reason ? `Administrator correction: ${reason}` : 'Administrator correction', changes: p.changes.map((x) => ({ field: x.field, before: x.before, after: x.after })) as never } });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'ASSIGNMENT_CORRECTED', entity: 'Assignment', entityId: id,
        metadata: { reason: reason || null, status: p.status, submissions: p.submissions, changes: p.changes.map((x) => ({ field: x.field, before: x.before, after: x.after })), ...(rescaled.length && { rescaled }) },
      }, tx);
    });
    return this.prisma.assignment.findUniqueOrThrow({ where: { id } });
  }

  private async plan(tx: Tx, id: string, c: AssignmentCorrectionChanges) {
    await tx.$queryRaw`SELECT 1 FROM "Assignment" WHERE "id" = ${id} FOR UPDATE`;
    const a = await tx.assignment.findUnique({ where: { id } });
    if (!a) throw new AppError(HttpStatus.NOT_FOUND, 'ASSIGNMENT_NOT_FOUND', 'Assignment not found.');
    if (a.status === 'ARCHIVED') throw new AppError(HttpStatus.CONFLICT, 'ASSIGNMENT_ARCHIVED', 'This assignment is archived and read only. Restore it first.');
    const data: Prisma.AssignmentUncheckedUpdateInput = {};
    const changes: Array<{ field: string; label: string; before: unknown; after: unknown }> = [];
    const set = (field: keyof AssignmentCorrectionChanges, before: unknown, after: unknown, value: unknown = after) => {
      if (after === undefined) return;
      const same = before instanceof Date && typeof after === 'string' ? before.getTime() === new Date(after).getTime() : before === after;
      if (same) return;
      changes.push({ field, label: LABELS[field], before: before instanceof Date ? before.toISOString() : before, after });
      (data as Record<string, unknown>)[field] = value;
    };
    if (c.title !== undefined && c.title.trim().length < 3) throw new AppError(HttpStatus.BAD_REQUEST, 'TITLE_INVALID', 'Enter a title of at least 3 characters.');
    if (c.instructions !== undefined && !c.instructions.trim()) throw new AppError(HttpStatus.BAD_REQUEST, 'INSTRUCTIONS_REQUIRED', 'Give the instructions.');
    if (c.maximumMarks !== undefined && (!Number.isInteger(c.maximumMarks) || c.maximumMarks < 1)) throw new AppError(HttpStatus.BAD_REQUEST, 'MARKS_INVALID', 'The maximum marks must be a whole number, at least 1.');
    if ((c.allowResubmission ?? a.allowResubmission) === false && (c.maxResubmissions ?? 0) > 0) throw new AppError(HttpStatus.BAD_REQUEST, 'RESUBMISSION_RULES', 'Allow resubmission before setting how many are allowed.');
    if (c.courseId !== undefined && c.courseId !== a.courseId && !(await tx.course.findUnique({ where: { id: c.courseId }, select: { id: true } }))) throw new AppError(HttpStatus.BAD_REQUEST, 'COURSE_NOT_FOUND', 'That course does not exist. Choose one of the courses listed.');
    if (c.divisionId !== undefined && c.divisionId !== a.divisionId && !(await tx.division.findUnique({ where: { id: c.divisionId }, select: { id: true } }))) throw new AppError(HttpStatus.BAD_REQUEST, 'LEVEL_NOT_FOUND', 'That level does not exist. Choose one of the levels listed.');
    set('title', a.title, c.title?.trim());
    set('description', a.description, c.description === undefined ? undefined : (c.description?.trim() || null));
    set('instructions', a.instructions, c.instructions?.trim());
    set('deadline', a.deadline, c.deadline, c.deadline && new Date(c.deadline));
    set('points', a.points, c.points);
    set('maximumMarks', a.maximumMarks, c.maximumMarks);
    set('allowResubmission', a.allowResubmission, c.allowResubmission);
    set('maxResubmissions', a.maxResubmissions, c.maxResubmissions);
    set('allowLateSubmission', a.allowLateSubmission, c.allowLateSubmission);
    set('courseId', a.courseId, c.courseId);
    set('divisionId', a.divisionId, c.divisionId);
    const submissions = await tx.submission.count({ where: { assignmentId: id } });
    const newMax = c.maximumMarks ?? a.maximumMarks;
    const reviews = newMax !== a.maximumMarks
      ? (await tx.mentorReview.findMany({ where: { submission: { assignmentId: id }, score: { not: null } }, select: { id: true, score: true, status: true } })).map((r) => ({ id: r.id, score: r.score!, status: r.status }))
      : [];
    const marked = await tx.mentorReview.count({ where: { submission: { assignmentId: id }, score: { not: null } } });
    return { status: a.status, resultsPublished: a.resultsPublishedAt !== null, data, changes, submissions, marked, reviews, oldMax: a.maximumMarks, newMax, deadlineMoved: !!data.deadline, scope: !!(data.courseId || data.divisionId) };
  }

  private view(p: Awaited<ReturnType<AssignmentCorrectionsService['plan']>>) {
    const effects: string[] = [];
    effects.push(p.submissions ? `${p.submissions} submission(s) exist. The students' work, files and dates are not changed.` : 'No student has submitted yet: the change applies as an ordinary edit.');
    if (p.deadlineMoved) effects.push(`The deadline changes; the assignment stays ${p.status === 'CLOSED' ? 'closed (reopen it to accept submissions again)' : p.status.toLowerCase()}. Submissions already made stay valid.`);
    if (p.scope) effects.push('The course or level changes: students of the new course and level see the assignment from now on; work already submitted stays with its students.');
    if (p.reviews.length) effects.push(`${p.reviews.length} mark(s) already given are scaled proportionally to the new maximum (rounded to whole marks)${p.resultsPublished ? '; results are already published, so students see the new marks' : ''}. Each old and new mark is kept in the audit log.`);
    return {
      changes: p.changes, status: p.status, submissions: p.submissions, marked: p.marked, resultsPublished: p.resultsPublished,
      significant: p.submissions > 0 && p.changes.length > 0, reasonRequired: p.submissions > 0,
      rescale: p.reviews.length ? { from: p.oldMax, to: p.newMax, marks: p.reviews.length, sample: p.reviews.slice(0, 20).map((r) => ({ before: r.score, after: scaleScore(r.score, p.oldMax, p.newMax) })) } : null,
      effects,
    };
  }
}
