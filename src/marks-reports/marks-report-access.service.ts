/**
 * Coaches in the marks report (owner 2026-11-30): "The coach can also edit the marks if the Head Coach gives them the
 * access" — with "also change marks" and "Head Coach or Administrator" chosen by the owner.
 *
 *   - Access: the subject's Head Coach, or an Administrator, switches a Coach's marks report access on or off for one
 *     subject (MarksReportAccess; off by default; audited). With it the Coach opens that subject's report, filters and
 *     exports it, records Suspected to Cheat / Coming to Camp, and proposes mark changes.
 *   - Mark change: only for a question whose mark is APPROVED (others go through marking as before); a reason is
 *     required. Owner 2026-11-30: "Head Coaches do not have to approve … changed automatically" — the change applies at
 *     once, the way an Administrator correction does, every earlier mark kept as history; Head Coaches and
 *     Administrators see every change (list).
 */
import { NOT_ARCHIVED } from '../users/not-archived.js';
import { randomUUID } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AccessService } from '../common/access/access.service.js';
import { isAdmin, isCoach, isHeadCoach } from '../common/access/roles.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hundredths, sameMarks, sumMarks, toMarks, toMarks0 } from '../test-management/marks.js';
import { composeFinalMarking, lockedNow } from '../test-management/question/question-store.js';

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 15_000, timeout: 60_000 } as const;
const who = { select: { firstName: true, lastName: true, username: true } } as const;
const person = (u: { firstName: string; lastName: string; username: string } | null | undefined) =>
  (u ? `${u.firstName} ${u.lastName}`.trim() || u.username : null);

const err = {
  notHead: () => new AppError(HttpStatus.FORBIDDEN, 'SCOPE_FORBIDDEN', 'Only the Head Coach of this subject or an Administrator can change who uses its marks report.'),
  notCoach: () => new AppError(HttpStatus.BAD_REQUEST, 'NOT_A_COACH', 'Marks report access is given to Coaches only. Choose a Coach of this subject.'),
  noAccess: () => new AppError(HttpStatus.FORBIDDEN, 'REPORT_ACCESS_REQUIRED', 'You need marks report access for this subject to change its marks. Ask the subject\'s Head Coach.'),
  notApproved: () => new AppError(HttpStatus.CONFLICT, 'MARK_NOT_APPROVED', 'This question has no approved mark yet. Change it through marking instead (it is still being marked or reviewed).'),
  changedSince: (now: number) => new AppError(HttpStatus.CONFLICT, 'MARK_CHANGED_SINCE_REQUEST', `The approved mark of this question is now ${now}, not the mark this request started from. Reject this request; a new value can be proposed again.`),
  same: () => new AppError(HttpStatus.BAD_REQUEST, 'MARK_UNCHANGED', 'The new mark is the same as the approved mark. Enter a different mark.'),
  range: (max: number) => new AppError(HttpStatus.BAD_REQUEST, 'MARKS_OUT_OF_RANGE', `Enter a mark from 0 to ${max}, with at most two decimals.`),
  submission: () => new AppError(HttpStatus.NOT_FOUND, 'SUBMISSION_NOT_FOUND', 'This paper does not exist (it may have been moved). Reload the page.'),
  question: () => new AppError(HttpStatus.BAD_REQUEST, 'QUESTION_NOT_FOUND', 'This test has no such question. Reload the page.'),
};

/** The approved mark of one question of one paper (null when it is not approved). */
async function approvedMark(db: Tx | PrismaService, sub: { id: string; status: string; finalMarkingId: string | null }, mode: string, questionId: string): Promise<number | null> {
  if (mode === 'QUESTION') {
    const t = await db.testQuestionTask.findFirst({
      where: { submissionId: sub.id, questionId, round: 'FIRST' }, orderBy: { createdAt: 'desc' },
      select: { status: true, decisions: { where: { supersededAt: null }, select: { marks: true } } },
    });
    return t && t.status === 'APPROVED' && t.decisions.length === 1 ? toMarks(t.decisions[0].marks) : null;
  }
  if (!['APPROVED', 'PUBLISHED'].includes(sub.status) || !sub.finalMarkingId) return null;
  const m = await db.testMarking.findUnique({ where: { id: sub.finalMarkingId }, select: { status: true, scores: { where: { questionId }, select: { marks: true } } } });
  return m && m.status === 'APPROVED' && m.scores[0] ? toMarks(m.scores[0].marks) : null;
}

@Injectable()
export class MarksReportAccessService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessService, private readonly audit: AuditService) {}

  /** The subjects whose marks report this Coach was given. */
  async grantedProgrammes(user: AuthUser): Promise<string[]> {
    if (!isCoach(user)) return [];
    return (await this.prisma.marksReportAccess.findMany({ where: { coachId: user.id }, select: { disciplineId: true } })).map((g) => g.disciplineId);
  }

  async hasGrant(user: AuthUser, disciplineId: string): Promise<boolean> {
    if (!isCoach(user)) return false;
    return (await this.prisma.marksReportAccess.count({ where: { coachId: user.id, disciplineId } })) > 0;
  }

  private async assertManager(user: AuthUser, disciplineId: string) {
    if (isAdmin(user)) return;
    if (isHeadCoach(user) && (await this.access.headedProgrammes(user)).includes(disciplineId)) return;
    throw err.notHead();
  }

  // ── Access ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The Coaches of a subject (members or marker authorisations) and whether each has its marks report. */
  async listAccess(programmeId: string, user: AuthUser) {
    await this.assertManager(user, programmeId);
    const [members, markers, grants] = await Promise.all([
      this.prisma.programmeMembership.findMany({ where: { disciplineId: programmeId, isActive: true, user: { role: 'MENTOR' } }, select: { userId: true } }),
      this.prisma.markerAuthorization.findMany({ where: { disciplineId: programmeId, revokedAt: null }, select: { coachId: true } }),
      this.prisma.marksReportAccess.findMany({ where: { disciplineId: programmeId }, include: { grantedBy: who } }),
    ]);
    const ids = [...new Set([...members.map((m) => m.userId), ...markers.map((m) => m.coachId), ...grants.map((g) => g.coachId)])];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids }, role: 'MENTOR', ...NOT_ARCHIVED }, select: { id: true, username: true, firstName: true, lastName: true } });
    const byCoach = new Map(grants.map((g) => [g.coachId, g]));
    return users
      .map((u) => {
        const g = byCoach.get(u.id);
        return { coachId: u.id, name: person(u) ?? u.username, username: u.username, granted: !!g, grantedBy: g ? person(g.grantedBy) : null, grantedAt: g?.grantedAt.toISOString() ?? null };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async setAccess(programmeId: string, coachId: string, granted: boolean, user: AuthUser) {
    await this.assertManager(user, programmeId);
    const coach = await this.prisma.user.findUnique({ where: { id: coachId }, select: { role: true } });
    if (!coach || coach.role !== 'MENTOR') throw err.notCoach();
    const had = (await this.prisma.marksReportAccess.count({ where: { coachId, disciplineId: programmeId } })) > 0;
    if (had !== granted) {
      if (granted) await this.prisma.marksReportAccess.create({ data: { coachId, disciplineId: programmeId, grantedById: user.id } });
      else await this.prisma.marksReportAccess.delete({ where: { coachId_disciplineId: { coachId, disciplineId: programmeId } } });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: granted ? 'MARKS_REPORT_ACCESS_GRANTED' : 'MARKS_REPORT_ACCESS_REVOKED',
        entity: 'MarksReportAccess', entityId: coachId, metadata: { programmeId, coachId },
      });
    }
    return this.listAccess(programmeId, user);
  }

  // ── Proposed mark changes ──────────────────────────────────────────────────────────────────────────────────────

  private async paper(submissionId: string) {
    const s = await this.prisma.testSubmission.findUnique({
      where: { id: submissionId },
      select: { id: true, status: true, finalMarkingId: true, versionCount: true, test: { select: { id: true, disciplineId: true, markingMode: true } } },
    });
    if (!s || s.versionCount === 0) throw err.submission();
    return s;
  }

  /**
   * A Coach with access changes one APPROVED question mark (owner 2026-11-30: "they should be changed automatically" — no
   * approval step). In one transaction, under the paper's lock: the current approved mark is read again, then
   *   - question marking: the current decision is superseded by an ADJUSTED one; an approved paper gets a new COMPOSED
   *     final marking;
   *   - paper marking: a new ADJUSTMENT final marking with the change logged (TestMarkChange).
   * Every earlier mark stays as history; the change itself is recorded (MarkChangeRequest, status APPROVED, by the Coach)
   * and audited (MARK_CHANGED_FROM_REPORT). Results and rankings follow the final marking.
   */
  async change(dto: { submissionId: string; questionOrder: number; newMarks: number; reason: string }, user: AuthUser) {
    const s0 = await this.paper(dto.submissionId);
    if (!(await this.hasGrant(user, s0.test.disciplineId))) throw err.noAccess();
    const q = await this.prisma.testQuestion.findFirst({ where: { testId: s0.test.id, order: dto.questionOrder }, select: { id: true, order: true, maxMarks: true } });
    if (!q) throw err.question();
    if (!Number.isFinite(dto.newMarks) || dto.newMarks < 0 || dto.newMarks > q.maxMarks || hundredths(dto.newMarks) !== Math.round(dto.newMarks * 100)) throw err.range(q.maxMarks);
    const newMarks = dto.newMarks;
    const changeId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "TestSubmission" WHERE "id" = ${s0.id} FOR UPDATE`;
      const t = await lockedNow(tx);
      const r = await this.adjust(tx, s0.id, q, newMarks, `Changed from the marks report: ${dto.reason}`, user, t);
      await tx.markChangeRequest.create({
        data: { id: changeId, submissionId: s0.id, questionId: q.id, oldMarks: r.oldMarks, newMarks, reason: dto.reason, status: 'APPROVED', requestedById: user.id, decidedById: user.id, decidedAt: t },
      });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'MARK_CHANGED_FROM_REPORT', entity: 'MarkChangeRequest', entityId: changeId,
        metadata: { submissionId: s0.id, question: q.order, from: r.oldMarks, to: newMarks, totalBefore: r.before, totalAfter: r.after, reason: dto.reason },
      }, tx);
    }, TX);
    return (await this.list({ id: changeId }, user))[0];
  }

  /**
   * Replace one APPROVED question mark, under the paper's lock (the caller holds it): the current approved mark is read
   * again, then — question marking — the current decision is superseded by an ADJUSTED one and an approved paper gets a
   * new COMPOSED final marking; — paper marking — a new ADJUSTMENT final marking with the change logged
   * (TestMarkChange). Every earlier mark stays as history; totals are recomputed by the existing marking code (exact
   * hundredths). Shared by a Coach's change and by an approved spreadsheet request (Google Workspace, stage 4).
   */
  private async adjust(tx: Tx, submissionId: string, q: { id: string }, newMarks: number, why: string, user: AuthUser, t: Date, expectOld?: number) {
    const s = await tx.testSubmission.findUniqueOrThrow({ where: { id: submissionId }, select: { id: true, status: true, finalMarkingId: true, currentVersionId: true, test: { select: { id: true, markingMode: true } } } });
    const oldMarks = await approvedMark(tx, s, s.test.markingMode, q.id);
    if (oldMarks === null) throw err.notApproved();
    if (expectOld !== undefined && !sameMarks(oldMarks, expectOld)) throw err.changedSince(oldMarks);
    if (sameMarks(oldMarks, newMarks)) throw err.same();
    const before = s.finalMarkingId ? toMarks((await tx.testMarking.findUnique({ where: { id: s.finalMarkingId }, select: { totalMarks: true } }))?.totalMarks ?? null) : null;
    let after: number | null = before;
    if (s.test.markingMode === 'QUESTION') {
      const task = await tx.testQuestionTask.findFirstOrThrow({
        where: { submissionId: s.id, questionId: q.id, round: 'FIRST' }, orderBy: { createdAt: 'desc' },
        select: { id: true, currentCycle: true, decisions: { where: { supersededAt: null }, select: { id: true, cycle: true } } },
      });
      const d = task.decisions[0];
      await tx.testQuestionDecision.update({ where: { id: d.id }, data: { supersededAt: t, supersededById: user.id, supersedeReason: why } });
      await tx.testQuestionDecision.create({ data: { id: randomUUID(), taskId: task.id, cycle: d.cycle ?? Math.max(1, task.currentCycle), source: 'ADJUSTED', marks: newMarks, sourceVersionId: null, reason: why, decidedById: user.id, decidedAt: t } });
      if (['APPROVED', 'PUBLISHED'].includes(s.status)) {
        const finalId = await composeFinalMarking(tx, s.id, s.test.id, s.currentVersionId, user.id, t);
        await tx.testSubmission.update({ where: { id: s.id }, data: { finalMarkingId: finalId, updatedAt: t } });
        after = toMarks((await tx.testMarking.findUniqueOrThrow({ where: { id: finalId }, select: { totalMarks: true } })).totalMarks);
      }
    } else {
      const base = await tx.testMarking.findUniqueOrThrow({ where: { id: s.finalMarkingId! }, select: { versionId: true, comment: true, scores: { select: { questionId: true, marks: true, comment: true } } } });
      const scores = base.scores.map((x) => ({ ...x, marks: x.questionId === q.id ? newMarks : toMarks(x.marks) }));
      const total = sumMarks(scores.map((x) => x.marks));
      const mid = randomUUID();
      await tx.testMarking.create({ data: { id: mid, submissionId: s.id, kind: 'ADJUSTMENT', markerId: user.id, versionId: base.versionId, status: 'DRAFT', comment: base.comment, createdAt: t, updatedAt: t } });
      await tx.testMarkingScore.createMany({ data: scores.map((x) => ({ id: randomUUID(), markingId: mid, questionId: x.questionId, marks: x.marks, comment: x.comment, updatedAt: t })) });
      await tx.testMarkChange.create({ data: { id: randomUUID(), markingId: mid, questionId: q.id, oldMarks, newMarks, changedById: user.id, changedByRole: user.role, reason: why, createdAt: t } });
      await tx.testMarking.update({ where: { id: mid }, data: { totalMarks: total, status: 'APPROVED', submittedAt: t, approvedAt: t, updatedAt: t } });
      await tx.testSubmission.update({ where: { id: s.id }, data: { finalMarkingId: mid, updatedAt: t } });
      after = total;
    }
    return { oldMarks, before, after, published: s.status === 'PUBLISHED' };
  }

  // ── Mark changes proposed in a Google spreadsheet (Google Workspace, stage 4; owner decision 2, 2026-12-01) ──────

  /**
   * A spreadsheet's new value for one question mark becomes a PENDING request — nothing changes until a Head Coach of
   * the subject or an Administrator approves it here. Refused when the question has no approved mark yet (it is still
   * in marking: corrections go through marking). One pending spreadsheet request per paper and question: a newer value
   * replaces (withdraws) the older one; the same value again returns the existing request.
   */
  async proposeFromSheet(p: { submissionId: string; questionOrder: number; newMarks: number; sheetId: string; sheetTitle: string; label: string }):
    Promise<{ outcome: 'PROPOSED' | 'REJECTED'; message: string; requestId?: string; oldMarks?: number }> {
    const s = await this.prisma.testSubmission.findUnique({ where: { id: p.submissionId }, select: { id: true, status: true, finalMarkingId: true, versionCount: true, test: { select: { id: true, markingMode: true, archivedAt: true } } } });
    if (!s || s.versionCount === 0) return { outcome: 'REJECTED', message: 'This paper no longer exists in this examination.' };
    if (s.test.archivedAt) return { outcome: 'REJECTED', message: 'This examination is archived; its marks are no longer changed.' };
    const q = await this.prisma.testQuestion.findFirst({ where: { testId: s.test.id, order: p.questionOrder }, select: { id: true, order: true, maxMarks: true } });
    if (!q) return { outcome: 'REJECTED', message: 'This examination has no such question.' };
    if (!Number.isFinite(p.newMarks) || p.newMarks < 0 || p.newMarks > q.maxMarks || hundredths(p.newMarks) !== Math.round(p.newMarks * 100)) {
      return { outcome: 'REJECTED', message: `Enter a mark from 0 to ${q.maxMarks}, with at most two decimals.` };
    }
    const oldMarks = await approvedMark(this.prisma, s, s.test.markingMode, q.id);
    if (oldMarks === null) return { outcome: 'REJECTED', message: `Q${q.order} has no approved mark yet (it is still being marked or reviewed); change it through marking, not the spreadsheet.` };
    if (sameMarks(oldMarks, p.newMarks)) return { outcome: 'REJECTED', message: `Q${q.order} is already ${oldMarks}.` };
    const pending = await this.prisma.markChangeRequest.findMany({ where: { submissionId: s.id, questionId: q.id, status: 'PENDING', source: 'GOOGLE_SHEET' } });
    const same = pending.find((r) => sameMarks(toMarks0(r.newMarks), p.newMarks) && sameMarks(toMarks0(r.oldMarks), oldMarks));
    const published = s.status === 'PUBLISHED' ? ' The result is published: an approval will change it, as any correction does.' : '';
    if (same) return { outcome: 'PROPOSED', requestId: same.id, oldMarks, message: `change of Q${q.order} from ${oldMarks} to ${p.newMarks} already awaits approval.${published}` };
    const id = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      if (pending.length) {
        await tx.markChangeRequest.updateMany({ where: { id: { in: pending.map((r) => r.id) } }, data: { status: 'WITHDRAWN', decisionNote: 'Replaced by a newer value from the spreadsheet.', decidedAt: new Date() } });
      }
      await tx.markChangeRequest.create({
        data: {
          id, submissionId: s.id, questionId: q.id, oldMarks, newMarks: p.newMarks, status: 'PENDING', source: 'GOOGLE_SHEET', sheetId: p.sheetId,
          requestedById: null, requestedByLabel: p.label, reason: `Proposed in the spreadsheet "${p.sheetTitle}".`.slice(0, 500),
        },
      });
      await this.audit.log({
        actorId: null, actorRole: 'GOOGLE_SHEET', action: 'MARK_CHANGE_REQUESTED', entity: 'MarkChangeRequest', entityId: id,
        metadata: { submissionId: s.id, question: q.order, from: oldMarks, to: p.newMarks, sheetId: p.sheetId, editor: p.label, replaced: pending.map((r) => r.id) },
      }, tx);
    });
    return { outcome: 'PROPOSED', requestId: id, oldMarks, message: `change of Q${q.order} from ${oldMarks} to ${p.newMarks} sent for approval (Head Coach or Administrator).${published}` };
  }

  /**
   * Approve or reject a PENDING request (a Head Coach of the subject, or an Administrator). Approval re-checks that the
   * approved mark is still the one the request started from (409 MARK_CHANGED_SINCE_REQUEST otherwise: the decision
   * would be based on an old mark), then applies it exactly as a correction from the marks report.
   */
  async decide(id: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, user: AuthUser) {
    const r = await this.prisma.markChangeRequest.findUnique({ where: { id }, include: { question: { select: { id: true, order: true } }, submission: { select: { id: true, testId: true, test: { select: { disciplineId: true } } } } } });
    if (!r) throw new AppError(HttpStatus.NOT_FOUND, 'MARK_CHANGE_NOT_FOUND', 'This mark change request does not exist. Reload the page.');
    await this.assertManager(user, r.submission.test.disciplineId);
    if (r.status !== 'PENDING') throw new AppError(HttpStatus.CONFLICT, 'MARK_CHANGE_NOT_PENDING', `This request is already ${r.status.toLowerCase()}.`);
    const oldMarks = toMarks0(r.oldMarks), newMarks = toMarks0(r.newMarks);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "TestSubmission" WHERE "id" = ${r.submissionId} FOR UPDATE`;
      const t = await lockedNow(tx);
      const fresh = await tx.markChangeRequest.findUniqueOrThrow({ where: { id }, select: { status: true } });
      if (fresh.status !== 'PENDING') throw new AppError(HttpStatus.CONFLICT, 'MARK_CHANGE_NOT_PENDING', `This request is already ${fresh.status.toLowerCase()}.`);
      if (decision === 'REJECT') {
        await tx.markChangeRequest.update({ where: { id }, data: { status: 'REJECTED', decidedById: user.id, decidedAt: t, decisionNote: note ?? null } });
        await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'MARK_CHANGE_REJECTED', entity: 'MarkChangeRequest', entityId: id, metadata: { submissionId: r.submissionId, question: r.question.order, from: oldMarks, to: newMarks, note: note ?? null } }, tx);
        return;
      }
      const a = await this.adjust(tx, r.submissionId, r.question, newMarks, `Approved request: ${r.reason}${note ? ` (${note})` : ''}`, user, t, oldMarks);
      await tx.markChangeRequest.update({ where: { id }, data: { status: 'APPROVED', decidedById: user.id, decidedAt: t, decisionNote: note ?? null } });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'MARK_CHANGE_APPROVED', entity: 'MarkChangeRequest', entityId: id,
        metadata: { submissionId: r.submissionId, question: r.question.order, from: oldMarks, to: newMarks, totalBefore: a.before, totalAfter: a.after, published: a.published, note: note ?? null, source: r.source },
      }, tx);
    }, TX);
    // Spreadsheets of this examination show the new approved mark and total at their next synchronisation.
    await this.prisma.googleSheet.updateMany({ where: { testId: r.submission.testId, status: 'ACTIVE' }, data: { dirtyAt: new Date() } });
    return (await this.list({ id }, user))[0];
  }

  /**
   * Mark changes made from the report: Administrators every one; a Head Coach those of the subjects they head; a Coach
   * their own. Optional programme / status / paper filters.
   */
  async list(f: { id?: string; programmeId?: string; status?: string; submissionId?: string }, user: AuthUser) {
    let where: Prisma.MarkChangeRequestWhereInput = {
      ...(f.id && { id: f.id }), ...(f.status && { status: f.status as never }), ...(f.submissionId && { submissionId: f.submissionId }),
      ...(f.programmeId && { submission: { test: { disciplineId: f.programmeId } } }),
    };
    if (!isAdmin(user)) {
      if (isHeadCoach(user)) where = { AND: [where, { submission: { test: { disciplineId: { in: await this.access.headedProgrammes(user) } } } }] };
      else if (isCoach(user)) where = { AND: [where, { requestedById: user.id }] };
      else return [];
    }
    const rows = await this.prisma.markChangeRequest.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 500,
      include: {
        requestedBy: who, decidedBy: who,
        question: { select: { order: true, maxMarks: true } },
        submission: { select: { id: true, publicCode: true, testId: true, test: { select: { title: true, discipline: { select: { name: true } } } }, student: who } },
      },
    });
    return rows.map((r) => ({
      id: r.id, status: r.status, submissionId: r.submissionId, testId: r.submission.testId, testTitle: r.submission.test.title, subject: r.submission.test.discipline.name,
      student: person(r.submission.student), question: r.question.order, maxMarks: r.question.maxMarks,
      oldMarks: toMarks0(r.oldMarks), newMarks: toMarks0(r.newMarks), reason: r.reason,
      requestedBy: person(r.requestedBy) ?? r.requestedByLabel, requestedAt: r.createdAt.toISOString(), source: r.source, sheetId: r.sheetId,
      decidedBy: person(r.decidedBy), decidedAt: r.decidedAt?.toISOString() ?? null, decisionNote: r.decisionNote,
    }));
  }
}
