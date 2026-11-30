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
    const users = await this.prisma.user.findMany({ where: { id: { in: ids }, role: 'MENTOR' }, select: { id: true, username: true, firstName: true, lastName: true } });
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
      const s = await tx.testSubmission.findUniqueOrThrow({ where: { id: s0.id }, select: { id: true, status: true, finalMarkingId: true, currentVersionId: true, test: { select: { id: true, markingMode: true } } } });
      const oldMarks = await approvedMark(tx, s, s.test.markingMode, q.id);
      if (oldMarks === null) throw err.notApproved();
      if (sameMarks(oldMarks, newMarks)) throw err.same();
      const why = `Changed from the marks report: ${dto.reason}`;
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
      await tx.markChangeRequest.create({
        data: { id: changeId, submissionId: s.id, questionId: q.id, oldMarks, newMarks, reason: dto.reason, status: 'APPROVED', requestedById: user.id, decidedById: user.id, decidedAt: t },
      });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'MARK_CHANGED_FROM_REPORT', entity: 'MarkChangeRequest', entityId: changeId,
        metadata: { submissionId: s.id, question: q.order, from: oldMarks, to: newMarks, totalBefore: before, totalAfter: after, reason: dto.reason },
      }, tx);
    }, TX);
    return (await this.list({ id: changeId }, user))[0];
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
      requestedBy: person(r.requestedBy), requestedAt: r.createdAt.toISOString(),
      decidedBy: person(r.decidedBy), decidedAt: r.decidedAt?.toISOString() ?? null, decisionNote: r.decisionNote,
    }));
  }
}
