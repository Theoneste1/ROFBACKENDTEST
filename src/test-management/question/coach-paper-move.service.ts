/**
 * A marking coach moves a paper that was sent to the wrong test (owner 2026-11-29: "I am marking Physics and find a paper
 * that should have been submitted to Computing — I should be able to move it to where it is supposed to be"). Detected
 * BEFORE the paper is marked.
 *
 * Who: a Coach or Head Coach who may mark the paper's subject (can_mark_subject) AND is a marker of at least one question
 * of the paper's test (question-level marking). Administrators use their own reassignment (unchanged).
 * What: only a paper with NO marking work: every question task FIRST and either untouched or opened by THIS coach without
 * any marks (no saved marks, versions, draft changes or decisions; no other coach ever opened it), no paper-level marking,
 * review, withdrawal or publication. The coach's open question is given back; the empty history of the opened questions
 * (claim, empty assessment, events, the coach's paper views) and the untouched tasks are removed inside the move
 * (rof.admin_paper_move; the database refuses anything carrying marks); then the paper moves exactly as an Administrator's
 * reassignment does (same checks, correction row, TEST_SUBMISSION_REASSIGNED audit), plus TEST_SUBMISSION_MOVED_BY_MARKER
 * with what was removed. Blind: nothing about the student is returned.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import { isCoach, isHeadCoach, unsupportedRole } from '../../common/access/roles.js';
import type { AuthUser } from '../../common/auth-user.js';
import { AppError } from '../../common/errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { assertBlind } from '../marking-rules.js';
import { mayMark } from '../marker-reach.js';
import { SubmissionReassignmentService } from '../submission-reassignment.service.js';
import { QuestionMarkerService, parseRef } from './question-marker.service.js';
import { lockCoaches, projectPapers } from './question-store.js';
import { qmErrors } from './question-rules.js';

type Tx = Prisma.TransactionClient;

const STARTED = 'Marking has started on this paper, so ask an Administrator to move it.';
const startedError = (why: string) => new AppError(HttpStatus.CONFLICT, 'PAPER_MARKING_STARTED', STARTED, { why });

@Injectable()
export class CoachPaperMoveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marker: QuestionMarkerService,
    private readonly reassignment: SubmissionReassignmentService,
    private readonly audit: AuditService,
  ) {}

  /** GET /marking/tasks/:code/:ref/move — where this paper can go, and whether it can move now (blocked: why not). */
  async options(user: AuthUser, code: string, ref: string) {
    const p = await this.authorise(user, code, ref);
    let blocked: string | null = null;
    try {
      await this.check(this.prisma as unknown as Tx, p.submissionId);
    } catch (e) {
      if (e instanceof AppError) blocked = e.message;
      else throw e;
    }
    const out = { code, ...(await this.candidate(p.submissionId)), ...(await this.reassignment.destinationsForMarker(p.submissionId)), blocked };
    assertBlind(out);
    return out;
  }

  /** Owner 2026-11-29: coaches see the student's name and school (flat display strings only). */
  private async candidate(submissionId: string): Promise<{ candidateName: string; candidateSchool: string | null }> {
    const s = await this.prisma.testSubmission.findUniqueOrThrow({
      where: { id: submissionId }, select: { student: { select: { firstName: true, lastName: true, school: { select: { name: true } } } } },
    });
    return { candidateName: `${s.student.firstName ?? ''} ${s.student.lastName ?? ''}`.trim(), candidateSchool: s.student.school?.name ?? null };
  }

  /** POST /marking/tasks/:code/:ref/move { testId, level, reason }. */
  async move(user: AuthUser, code: string, ref: string, dto: { testId: string; level: string; reason: string }) {
    const p = await this.authorise(user, code, ref);
    const who = await this.candidate(p.submissionId);
    const result = await this.prisma.$transaction(async (tx) => {
      // Question-marking lock order: L1 (the coach) before the paper and its tasks.
      const holders = await tx.testQuestionTask.findMany({ where: { submissionId: p.submissionId, holderId: { not: null } }, select: { holderId: true } });
      await lockCoaches(tx, [user.id, ...holders.map((h) => h.holderId)]);
      const [sub] = await tx.$queryRaw<Array<{ id: string; testId: string }>>`SELECT "id", "testId" FROM "TestSubmission" WHERE "id" = ${p.submissionId} FOR UPDATE`;
      if (!sub || sub.testId !== p.testId) throw new AppError(HttpStatus.CONFLICT, 'SUBMISSION_CHANGED', 'This paper was moved meanwhile. Go back to the list.');
      await tx.$queryRaw`SELECT "id" FROM "TestQuestionTask" WHERE "submissionId" = ${p.submissionId} ORDER BY "id" FOR UPDATE`;
      const w = await this.check(tx, p.submissionId);
      const t = new Date();
      await tx.$executeRaw`SELECT set_config('rof.admin_paper_move', 'on', true)`;
      if (w.open.length) {
        await tx.testQuestionTask.updateMany({ where: { id: { in: w.open } }, data: { status: 'NOT_STARTED', holderId: null, claimId: null, lockExpiresAt: null, updatedAt: t } });
      }
      const paperViews = w.claimIds.length ? (await tx.testPaperAccess.deleteMany({ where: { claimId: { in: w.claimIds } } })).count : 0;
      const assessments = w.taskIds.length ? (await tx.testQuestionAssessment.deleteMany({ where: { taskId: { in: w.taskIds } } })).count : 0;
      const events = w.taskIds.length ? (await tx.testTaskEvent.deleteMany({ where: { taskId: { in: w.taskIds } } })).count : 0;
      const claims = w.taskIds.length ? (await tx.testTaskClaim.deleteMany({ where: { taskId: { in: w.taskIds } } })).count : 0;
      const tasks = w.taskIds.length ? (await tx.testQuestionTask.deleteMany({ where: { id: { in: w.taskIds } } })).count : 0;
      await tx.$executeRaw`SELECT set_config('rof.admin_paper_move', '', true)`;
      // No questions left: the paper is SUBMITTED again (its projection), as a never-marked answer.
      await projectPapers(tx, [p.submissionId], { id: user.id, role: user.role }, t);
      const r = await this.reassignment.moveInTx(tx, p.testId, p.submissionId, { testId: dto.testId, level: dto.level, reason: dto.reason, expectedTestId: p.testId }, user);
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'TEST_SUBMISSION_MOVED_BY_MARKER', entity: 'TestSubmission', entityId: p.submissionId,
        metadata: { publicCode: code, question: ref, before: r.before, after: r.after, reason: dto.reason, removed: { tasks, claims, assessments, events, paperViews } },
      }, tx);
      return { r, tasks };
    });
    const out = {
      moved: true, code, ...who,
      to: { testTitle: result.r.after.testTitle, subjectName: result.r.after.subjectName, level: result.r.after.level },
      removedQuestions: result.tasks,
      message: `${who.candidateName ? `${who.candidateName}'s paper` : 'Paper'} ${code} moved to "${result.r.after.testTitle}" (${result.r.after.subjectName}, ${result.r.after.level}). It has left your list.`,
    };
    assertBlind(out);
    return out;
  }

  /** The caller marks this test: a Coach or Head Coach who may mark the subject and is a marker of one of its questions. */
  private async authorise(user: AuthUser, code: string, ref: string) {
    this.marker.assertEnabled();
    if (!isCoach(user) && !isHeadCoach(user)) throw unsupportedRole();
    if (!parseRef(ref) || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) throw qmErrors.taskNotFound();
    const rows = await this.prisma.$queryRaw<Array<{ submissionId: string; testId: string; disciplineId: string; markingMode: string }>>`
      SELECT s."id" AS "submissionId", te."id" AS "testId", te."disciplineId", te."markingMode"::text AS "markingMode"
        FROM "TestSubmission" s JOIN "Test" te ON te."id" = s."testId" WHERE s."publicCode" = ${code}`;
    const p = rows[0];
    if (!p) throw qmErrors.taskNotFound();
    const marker = await this.prisma.testQuestionMarker.count({ where: { coachId: user.id, endedAt: null, question: { testId: p.testId } } });
    if (p.markingMode !== 'QUESTION' || marker === 0 || !(await mayMark(this.prisma, user.id, p.disciplineId))) {
      throw new AppError(HttpStatus.FORBIDDEN, 'MOVE_NOT_ALLOWED', 'You can move only papers of a test you are marking. Ask an Administrator to move this one.');
    }
    return p;
  }

  /** No marking work on the paper: only untouched questions, or questions this coach opened without any marks. */
  private async check(tx: Tx, submissionId: string) {
    const sub = await tx.testSubmission.findUniqueOrThrow({ where: { id: submissionId }, select: { publicationId: true } });
    if (sub.publicationId) throw startedError('published');
    const paper = (await tx.testMarkerAssignment.count({ where: { submissionId } })) + (await tx.testMarking.count({ where: { submissionId } }))
      + (await tx.testReview.count({ where: { submissionId } })) + (await tx.testResultWithdrawal.count({ where: { submissionId } }));
    if (paper > 0) throw startedError('paper-marking');
    const tasks = await tx.testQuestionTask.findMany({ where: { submissionId }, select: { id: true, round: true, status: true, holderId: true, claimId: true, reservedForId: true } });
    const open: string[] = [];
    for (const k of tasks) {
      if (k.round !== 'FIRST') throw startedError('second-assessment');
      if (k.status === 'NOT_STARTED' && !k.holderId && !k.claimId && !k.reservedForId) continue;
      // Hotfix 2026-11-29 (owner): a question ANOTHER coach holds with nothing typed no longer blocks the move; the hold ends now.
      if (k.status === 'IN_PROGRESS' && !k.reservedForId) { open.push(k.id); continue; }
      throw startedError(k.status === 'IN_PROGRESS' ? 'another-coach' : 'question-marked');
    }
    const taskIds = tasks.map((k) => k.id);
    let claimIds: string[] = [];
    if (taskIds.length) {
      const marked = await tx.testQuestionAssessment.count({
        where: { taskId: { in: taskIds }, OR: [{ marks: { not: null } }, { status: { notIn: ['DRAFT', 'ABANDONED'] } }, { versions: { some: {} } }, { draftChanges: { some: {} } }] },
      });
      const decided = await tx.testQuestionDecision.count({ where: { taskId: { in: taskIds } } });
      if (marked + decided > 0) throw startedError('marks-saved');
      // Hotfix 2026-11-29 (owner): openings by other coaches with nothing typed no longer block the move either.
      const claims = await tx.testTaskClaim.findMany({ where: { taskId: { in: taskIds } }, select: { id: true } });
      claimIds = claims.map((c) => c.id);
    }
    return { taskIds, open, claimIds };
  }
}
