/**
 * Reassign a submission (owner 2026-11-28): Administrators and Super Administrators correct a test answer that was
 * submitted under the wrong subject or level, without the student submitting again.
 *
 * The subject and the level are properties of the TEST (Test.disciplineId, Test.division); the submission also keeps the
 * student's level when it was made (TestSubmission.level, its ranking group). A correction is therefore one of:
 *   - the level only, within the same test (a test for every level): any stage. The marks stay valid; the result's
 *     ranking group changes, which is the correction;
 *   - another test (another subject, or the test of the right level): the SAME submission row moves — its id, public
 *     code, versions, pages and files, typed answer, timestamps, status history and audit history are kept. Nothing is
 *     copied or deleted. Refused once marking has started (a marker assignment, a marking, question tasks, a review, a
 *     publication or a withdrawal): those records belong to the original test's questions and maximum and can be neither
 *     carried over nor silently dropped. Also refused when the student already has a submission for the destination test,
 *     when the destination does not accept this answer's format, or when the level is not the destination's.
 * Every correction is audited (TEST_SUBMISSION_REASSIGNED: who, when, before, after, reason).
 *
 * Answer pages keep the test they were uploaded under (TestAnswerPage.testId; committed pages are write-protected by the
 * database): every read of a submitted page goes through its version and the submission, never through that column.
 */
import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { pageArgs, paginated } from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ListReassignableSubmissionsQueryDto, ReassignSubmissionDto } from './dto/submission.dto.js';
import { TestSubmissionsService } from './test-submissions.service.js';
import { TestsService } from './tests.service.js';
import { lockCoaches, projectPapers } from './question/question-store.js';

type Tx = Prisma.TransactionClient;

/** Why a destination test cannot take this submission (null: it can). */
export type DestinationProblem = 'SAME_TEST' | 'TEST_NOT_PUBLISHED' | 'DUPLICATE_SUBMISSION' | 'FORMAT_MISMATCH' | 'MARKING_STARTED';

const MARKING_STARTED_MESSAGE =
  'Marking of this answer has started under its current test. Moving it to another test would leave marks that belong to the '
  + 'current test\'s questions and maximum, so it is refused. You can still correct the level within the same test. To move it, '
  + 'first end the marking (return or reopen it so no marker holds it) — or keep it under this test and record the correction in a note.';

/** What already exists that belongs to the original test (any of these blocks a move to another test). */
export interface MarkingState {
  status: string; assignments: number; markings: number; questionTasks: number; reviews: number; withdrawals: number; published: boolean;
  /** Owner 2026-11-29: the question tasks were only PREPARED (FIRST, NOT_STARTED, never taken; no claim, assessment, event or decision). */
  preparedOnly: boolean;
}

// Hotfix 2026-11-29: a paper whose only "work" is a coach HOLDING a question with nothing typed shows MARKING_IN_PROGRESS
// (its projection); that is not marking either — the move ends the hold (owner: no 30-minute wait).
const markingStarted = (m: MarkingState) =>
  (m.status !== 'SUBMITTED' && !(m.status === 'MARKING_IN_PROGRESS' && m.questionTasks > 0 && m.preparedOnly)) || m.assignments > 0 || m.markings > 0 || (m.questionTasks > 0 && !m.preparedOnly) || m.reviews > 0 || m.withdrawals > 0 || m.published;

/** The answer's format needs: pages need uploads; a typed answer needs typing. */
function formatAccepts(format: string, answer: { pages: number; typed: boolean }): boolean {
  if (answer.pages > 0 && format === 'TYPED_ONLY') return false;
  if (answer.typed && format === 'UPLOAD_ONLY') return false;
  return true;
}

@Injectable()
export class SubmissionReassignmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly tests: TestsService,
    private readonly submissions: TestSubmissionsService,
  ) {}

  /**
   * GET /admin/test-submissions: submitted answers across every test — ?q (student name, username, student id, the
   * paper's public code or the test title), ?subjectId, ?level (the submission's level), ?status, ?testId. Newest first.
   */
  async search(q: ListReassignableSubmissionsQueryDto) {
    const term = q.q?.trim();
    const { page, limit, skip, take } = pageArgs(q);
    const where: Prisma.TestSubmissionWhereInput = {
      versionCount: { gt: 0 },
      ...(q.testId && { testId: q.testId }),
      ...(q.subjectId && { test: { disciplineId: q.subjectId } }),
      ...(q.level && { level: q.level }),
      ...(q.status && { status: q.status }),
      ...(term && {
        OR: [
          { student: { firstName: { contains: term, mode: 'insensitive' } } },
          { student: { lastName: { contains: term, mode: 'insensitive' } } },
          { student: { username: { contains: term, mode: 'insensitive' } } },
          { publicCode: { equals: term.toUpperCase() } },
          { test: { title: { contains: term, mode: 'insensitive' } } },
          ...(/^[0-9a-f-]{36}$/i.test(term) ? [{ studentId: term }, { id: term }] : []),
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.testSubmission.findMany({
        where, skip, take, orderBy: [{ firstSubmittedAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true, publicCode: true, status: true, level: true, firstSubmittedAt: true, lastSubmittedAt: true,
          student: { select: { id: true, username: true, firstName: true, lastName: true } },
          test: { select: { id: true, title: true, division: true, discipline: { select: { id: true, code: true, name: true } } } },
        },
      }),
      this.prisma.testSubmission.count({ where }),
    ]);
    return paginated(rows, total, page, limit);
  }

  /**
   * GET /admin/tests/:id/submissions/:submissionId/reassignment: the current test, subject and level; the levels; every
   * published test as a destination, each with whether it can take this answer and why not; whether marking has started.
   */
  async options(testId: string, submissionId: string, user: AuthUser) {
    await this.tests.loadInScope(testId, user);
    return this.optionsUnscoped(testId, submissionId);
  }

  private async optionsUnscoped(testId: string, submissionId: string) {
    const sub = await this.load(this.prisma, testId, submissionId);
    const marking = await this.markingState(this.prisma, sub);
    const started = markingStarted(marking);
    const [divisions, tests, taken] = await Promise.all([
      this.prisma.division.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }], select: { code: true, name: true } }),
      this.prisma.test.findMany({
        // Every published test, and always the current one (a level-only correction needs it).
        where: { OR: [{ status: 'PUBLISHED', archivedAt: null }, { id: sub.testId }] }, orderBy: [{ discipline: { name: 'asc' } }, { title: 'asc' }],
        select: { id: true, title: true, division: true, answerFormat: true, status: true, closesAt: true, discipline: { select: { id: true, code: true, name: true } } },
      }),
      this.prisma.testSubmission.findMany({ where: { studentId: sub.studentId }, select: { testId: true } }),
    ]);
    const takenIds = new Set(taken.map((t) => t.testId));
    const answer = { pages: sub.currentVersion?.pageCount ?? 0, typed: !!sub.currentVersion?.typedAnswer };
    const destinations = tests.map((t) => {
      const problem: DestinationProblem | null =
        t.id === sub.testId ? 'SAME_TEST'
          : started ? 'MARKING_STARTED'
            : takenIds.has(t.id) ? 'DUPLICATE_SUBMISSION'
              : !formatAccepts(t.answerFormat, answer) ? 'FORMAT_MISMATCH'
                : null;
      return { id: t.id, title: t.title, division: t.division, answerFormat: t.answerFormat, closesAt: t.closesAt, subject: t.discipline, available: problem === null || problem === 'SAME_TEST', problem };
    });
    return {
      submission: {
        id: sub.id, publicCode: sub.publicCode, status: sub.status, level: sub.level,
        firstSubmittedAt: sub.firstSubmittedAt, lastSubmittedAt: sub.lastSubmittedAt,
        student: sub.student, answer,
      },
      current: { test: { id: sub.test.id, title: sub.test.title, division: sub.test.division }, subject: sub.test.discipline, level: sub.level },
      markingStarted: started,
      marking,
      ...(started && { markingStartedMessage: MARKING_STARTED_MESSAGE }),
      // Owner 2026-11-29: questions only prepared for coaches (none taken) are removed when the answer moves to another test.
      preparedQuestions: marking.preparedOnly ? marking.questionTasks : 0,
      levels: divisions,
      destinations,
    };
  }

  /**
   * POST /admin/tests/:id/submissions/:submissionId/reassignment { testId, level, reason, expectedTestId? }.
   * 400 NO_CHANGE, LEVEL_NOT_FOUND, LEVEL_NOT_IN_TEST, FORMAT_MISMATCH; 404 TEST_NOT_FOUND, SUBMISSION_NOT_FOUND;
   * 409 NOTHING_SUBMITTED, TEST_NOT_PUBLISHED, DUPLICATE_SUBMISSION, MARKING_STARTED, SUBMISSION_CHANGED.
   */
  async reassign(testId: string, submissionId: string, dto: ReassignSubmissionDto, user: AuthUser) {
    await this.tests.loadInScope(testId, user);
    const result = await this.prisma.$transaction((tx) => this.correctOne(tx, testId, submissionId, dto, user, true));
    return { ...result, submission: await this.submissions.staffDetail(result.after.testId, submissionId, user) };
  }

  /**
   * Many answers at once (owner 2026-11-28: "reassign all the exams submitted in Middle Math into Junior Math in bulk"):
   * each exactly as reassign() — same checks, its own transaction, its correction row and audit entry. One that cannot
   * move is skipped with the reason; the others move. dryRun: every check, nothing written.
   */
  async reassignMany(dto: { submissionIds: string[]; testId: string; level?: string; reason: string; dryRun?: boolean }, user: AuthUser) {
    const ok: Array<{ submissionId: string; publicCode: string; student: string; from: string; to: string; moved: boolean; preparedRemoved: number }> = [];
    const skipped: Array<{ submissionId: string; publicCode: string | null; student: string | null; code: string; message: string }> = [];
    const write = dto.dryRun !== true;
    for (const submissionId of [...new Set(dto.submissionIds)]) {
      const s = await this.prisma.testSubmission.findUnique({ where: { id: submissionId }, select: { testId: true, level: true, publicCode: true, student: { select: { firstName: true, lastName: true } } } });
      const who = s ? `${s.student.firstName} ${s.student.lastName}`.trim() : null;
      if (!s) { skipped.push({ submissionId, publicCode: null, student: null, code: 'SUBMISSION_NOT_FOUND', message: 'Submission not found.' }); continue; }
      try {
        await this.tests.loadInScope(s.testId, user);
        const level = dto.level ?? s.level;
        if (!level) throw new AppError(HttpStatus.BAD_REQUEST, 'LEVEL_REQUIRED', 'This answer has no level yet: choose the level for the answers.');
        const one = { testId: dto.testId, level, reason: dto.reason, expectedTestId: s.testId };
        const r = await this.prisma.$transaction(async (tx) => {
          const out = await this.correctOne(tx, s.testId, submissionId, one, user, write);
          return out;
        });
        ok.push({ submissionId, publicCode: s.publicCode, student: who ?? '', from: `${r.before.subjectName} · ${r.before.testTitle} · ${r.before.level ?? '—'}`, to: `${r.after.subjectName} · ${r.after.testTitle} · ${r.after.level}`, moved: r.moved, preparedRemoved: r.preparedRemoved });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        skipped.push({ submissionId, publicCode: s.publicCode, student: who, code: e.code, message: e.message });
      }
    }
    return { dryRun: !write, ready: ok.length, ok, skipped };
  }

  /** One correction inside the caller's transaction: every check, then (write) the move, its correction row and audit. */
  private async correctOne(tx: Tx, testId: string, submissionId: string, dto: { testId: string; level: string; reason: string; expectedTestId?: string }, user: AuthUser, write: boolean) {
    {
      // Question-marking lock order (hotfix 2026-11-29): L1 of every coach holding a question of this paper before the paper.
      if (write) {
        const holders = await tx.testQuestionTask.findMany({ where: { submissionId, holderId: { not: null } }, select: { holderId: true } });
        await lockCoaches(tx, holders.map((h) => h.holderId));
      }
      // The row is locked: a concurrent submit, replacement, marking assignment or second correction waits.
      const [locked] = await tx.$queryRaw<Array<{ id: string; testId: string }>>`
        SELECT "id", "testId" FROM "TestSubmission" WHERE "id" = ${submissionId} FOR UPDATE`;
      if (!locked) throw submissionNotFound();
      if (locked.testId !== testId || (dto.expectedTestId && dto.expectedTestId !== locked.testId)) {
        throw new AppError(HttpStatus.CONFLICT, 'SUBMISSION_CHANGED', 'This answer was moved by someone else meanwhile. Reload the page and check it again.', { testId: locked.testId });
      }
      const sub = await this.load(tx, testId, submissionId);
      if (sub.versionCount === 0) throw new AppError(HttpStatus.CONFLICT, 'NOTHING_SUBMITTED', 'Nothing has been submitted yet: there is nothing to correct.');

      const level = await tx.division.findUnique({ where: { code: dto.level }, select: { code: true } });
      if (!level) throw new AppError(HttpStatus.BAD_REQUEST, 'LEVEL_NOT_FOUND', 'That level does not exist. Choose one of the levels listed.', { level: dto.level });

      const moving = dto.testId !== sub.testId;
      const dest = moving
        ? await tx.test.findUnique({ where: { id: dto.testId }, select: { id: true, title: true, status: true, archivedAt: true, division: true, answerFormat: true, discipline: { select: { id: true, code: true, name: true } } } })
        : { id: sub.test.id, title: sub.test.title, status: 'PUBLISHED', division: sub.test.division, answerFormat: sub.test.answerFormat, discipline: sub.test.discipline };
      if (!dest) throw new AppError(HttpStatus.NOT_FOUND, 'TEST_NOT_FOUND', 'The destination test was not found. Choose one of the tests listed.', { testId: dto.testId });
      if (!moving && dto.level === sub.level) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGE', 'Nothing changes: choose another test or another level.');
      if (dest.division !== 'ALL' && dest.division !== dto.level) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'LEVEL_NOT_IN_TEST', `The test "${dest.title}" is for the ${dest.division} level only. Choose that level, or a test for this level.`, { testDivision: dest.division, level: dto.level });
      }
      const marking = await this.markingState(tx, sub);
      if (moving) {
        if (dest.status !== 'PUBLISHED') throw new AppError(HttpStatus.CONFLICT, 'TEST_NOT_PUBLISHED', 'The destination test is not published. Choose a published test.', { testId: dest.id });
        if ('archivedAt' in dest && dest.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'TEST_NOT_PUBLISHED', 'The destination test is archived. Choose another test, or restore it first.', { testId: dest.id });
        if (markingStarted(marking)) throw new AppError(HttpStatus.CONFLICT, 'MARKING_STARTED', MARKING_STARTED_MESSAGE, { ...marking });
        const answer = { pages: sub.currentVersion?.pageCount ?? 0, typed: !!sub.currentVersion?.typedAnswer };
        if (!formatAccepts(dest.answerFormat, answer)) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'FORMAT_MISMATCH', `The test "${dest.title}" does not accept this kind of answer (${answer.pages > 0 ? 'uploaded pages' : 'a typed answer'}). Choose another test.`, { answerFormat: dest.answerFormat });
        }
        const existing = await tx.testSubmission.findUnique({ where: { testId_studentId: { testId: dest.id, studentId: sub.studentId } }, select: { id: true, publicCode: true } });
        if (existing) {
          throw new AppError(HttpStatus.CONFLICT, 'DUPLICATE_SUBMISSION', `This student already has an answer for "${dest.title}" (${existing.publicCode}). Two answers for one test are not allowed: correct or remove the other one first.`, { submissionId: existing.id, publicCode: existing.publicCode });
        }
      }

      const before0 = { testId: sub.test.id, testTitle: sub.test.title, subjectCode: sub.test.discipline.code, subjectName: sub.test.discipline.name, testDivision: sub.test.division, level: sub.level };
      const after0 = { testId: dest.id, testTitle: dest.title, subjectCode: dest.discipline.code, subjectName: dest.discipline.name, testDivision: dest.division, level: dto.level };
      const preparedRemoved = moving && marking.preparedOnly ? marking.questionTasks : 0;
      if (!write) return { before: before0, after: after0, moved: moving, preparedRemoved };
      if (preparedRemoved > 0) {
        // Owner 2026-11-29: questions only prepared for coaches (nobody took one) carry no marking work; they are removed
        // and the Head Coach prepares the questions again in the correct test. Recorded in the audit entry below.
        await tx.$executeRaw`SELECT set_config('rof.admin_paper_move', 'on', true)`;
        // Abandoned openings first (hotfix 2026-11-29): their paper views, empty assessments, events and ended claims.
        const taskIds = (await tx.testQuestionTask.findMany({ where: { submissionId: sub.id }, select: { id: true } })).map((t) => t.id);
        // Holds with nothing typed end now (owner 2026-11-29: no 30-minute wait).
        await tx.testQuestionTask.updateMany({ where: { id: { in: taskIds }, status: 'IN_PROGRESS' }, data: { status: 'NOT_STARTED', holderId: null, claimId: null, lockExpiresAt: null, updatedAt: new Date() } });
        const claimIds = (await tx.testTaskClaim.findMany({ where: { taskId: { in: taskIds } }, select: { id: true } })).map((c) => c.id);
        if (claimIds.length) await tx.testPaperAccess.deleteMany({ where: { claimId: { in: claimIds } } });
        await tx.testQuestionAssessment.deleteMany({ where: { taskId: { in: taskIds }, status: { in: ['ABANDONED', 'DRAFT'] }, marks: null } });
        await tx.testTaskEvent.deleteMany({ where: { taskId: { in: taskIds } } });
        await tx.testTaskClaim.deleteMany({ where: { taskId: { in: taskIds } } });
        await tx.testQuestionTask.deleteMany({ where: { submissionId: sub.id, round: 'FIRST', status: 'NOT_STARTED', claimId: null } });
        await tx.$executeRaw`SELECT set_config('rof.admin_paper_move', '', true)`;
        // No questions left: the paper is SUBMITTED again (its projection), as a never-marked answer (as the coach move does).
        await projectPapers(tx, [sub.id], { id: user.id, role: user.role }, new Date());
      }
      await tx.testSubmission.update({ where: { id: sub.id }, data: { testId: dest.id, level: dto.level } });
      const before = { testId: sub.test.id, testTitle: sub.test.title, subjectCode: sub.test.discipline.code, subjectName: sub.test.discipline.name, testDivision: sub.test.division, level: sub.level };
      const after = { testId: dest.id, testTitle: dest.title, subjectCode: dest.discipline.code, subjectName: dest.discipline.name, testDivision: dest.division, level: dto.level };
      // The correction, for reports and history (append-only): the names as they are now, the reason, who.
      await tx.testSubmissionCorrection.create({ data: {
        submissionId: sub.id, actorId: user.id, actorRole: user.role, reason: dto.reason,
        fromTestId: sub.test.id, fromTestTitle: sub.test.title, fromSubjectId: sub.test.discipline.id, fromSubjectName: sub.test.discipline.name,
        fromTestDivision: sub.test.division, fromLevel: sub.level,
        toTestId: dest.id, toTestTitle: dest.title, toSubjectId: dest.discipline.id, toSubjectName: dest.discipline.name,
        toTestDivision: dest.division, toLevel: dto.level,
      } });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'TEST_SUBMISSION_REASSIGNED', entity: 'TestSubmission', entityId: sub.id,
        metadata: { studentId: sub.studentId, publicCode: sub.publicCode, status: sub.status, before, after, reason: dto.reason, movedTest: moving, markingStarted: markingStarted(marking), ...(preparedRemoved > 0 && { preparedQuestionsRemoved: preparedRemoved }) },
      }, tx);
      return { before, after, moved: moving, preparedRemoved };
    }
  }

  /**
   * For a marking coach (owner 2026-11-29; the caller checks who may): where this paper can go — the current test and
   * level, the levels, every published test with whether it can take this answer. Never anything about the student.
   */
  async destinationsForMarker(submissionId: string) {
    const s = await this.prisma.testSubmission.findUnique({ where: { id: submissionId }, select: { testId: true } });
    if (!s) throw submissionNotFound();
    const o = await this.optionsUnscoped(s.testId, submissionId);
    return {
      current: { test: { id: o.current.test.id, title: o.current.test.title, testLevel: o.current.test.division }, subject: { name: o.current.subject.name }, level: o.current.level },
      levels: o.levels,
      destinations: o.destinations.filter((d) => d.problem !== 'SAME_TEST').map((d) => ({ id: d.id, title: d.title, testLevel: d.division, subject: { name: d.subject.name }, available: d.available, problem: d.problem === 'MARKING_STARTED' ? null : d.problem })),
    };
  }

  /** The move itself inside the caller's transaction (every check of an Administrator's move; the caller authorises). */
  moveInTx(tx: Tx, testId: string, submissionId: string, dto: { testId: string; level: string; reason: string; expectedTestId?: string }, user: AuthUser) {
    return this.correctOne(tx, testId, submissionId, dto, user, true);
  }

  /** GET …/reassignment/history: the corrections of this submission, newest first (from the audit log). */
  async history(testId: string, submissionId: string, user: AuthUser) {
    await this.tests.loadInScope(testId, user);
    await this.load(this.prisma, testId, submissionId);
    const rows = await this.prisma.auditLog.findMany({
      where: { entity: 'TestSubmission', entityId: submissionId, action: 'TEST_SUBMISSION_REASSIGNED' }, orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, actorRole: true, metadata: true, actor: { select: { id: true, username: true, firstName: true, lastName: true } } },
    });
    return rows.map((r) => {
      const m = (r.metadata ?? {}) as { before?: unknown; after?: unknown; reason?: string };
      return { id: r.id, at: r.createdAt, actorRole: r.actorRole, actor: r.actor, before: m.before ?? null, after: m.after ?? null, reason: m.reason ?? null };
    });
  }

  private async load(db: Tx | PrismaService, testId: string, submissionId: string) {
    const sub = await db.testSubmission.findFirst({
      where: { id: submissionId, testId },
      select: {
        id: true, testId: true, studentId: true, publicCode: true, status: true, level: true, versionCount: true, publicationId: true,
        firstSubmittedAt: true, lastSubmittedAt: true,
        student: { select: { id: true, username: true, firstName: true, lastName: true, division: { select: { code: true, name: true } } } },
        currentVersion: { select: { pageCount: true, typedAnswer: true } },
        test: { select: { id: true, title: true, division: true, answerFormat: true, discipline: { select: { id: true, code: true, name: true } } } },
      },
    });
    if (!sub) throw submissionNotFound();
    return sub;
  }

  private async markingState(db: Tx | PrismaService, sub: { id: string; status: string; publicationId: string | null }): Promise<MarkingState> {
    // Sequential: inside a transaction every query shares one connection.
    const assignments = await db.testMarkerAssignment.count({ where: { submissionId: sub.id } });
    const markings = await db.testMarking.count({ where: { submissionId: sub.id } });
    const questionTasks = await db.testQuestionTask.count({ where: { submissionId: sub.id } });
    const reviews = await db.testReview.count({ where: { submissionId: sub.id } });
    const withdrawals = await db.testResultWithdrawal.count({ where: { submissionId: sub.id } });
    let preparedOnly = false;
    if (questionTasks > 0) {
      const tasks = await db.testQuestionTask.findMany({ where: { submissionId: sub.id }, select: { id: true, round: true, status: true, claimId: true, holderId: true, reservedForId: true } });
      // Hotfix 2026-11-29 (owner): a question a coach currently HOLDS with nothing typed no longer blocks the move either; the
      // move ends that hold at once (below) instead of waiting 30 minutes for it to expire.
      preparedOnly = tasks.every((t) => t.round === 'FIRST' && !t.reservedForId
        && ((t.status === 'NOT_STARTED' && !t.claimId && !t.holderId) || t.status === 'IN_PROGRESS'));
      if (preparedOnly) {
        // Hotfix 2026-11-29 (owner: papers sent to the wrong test could not be moved): a question a coach OPENED and left
        // (claim ended, assessment ABANDONED with no marks, never submitted, nothing typed) carries no marking work either.
        // Such traces are cleared by the move (below); anything else — a decision, a version, a draft change, marks, an
        // open claim, an assessment in any other state — still means marking started.
        const ids = tasks.map((t) => t.id);
        const decisions = await db.testQuestionDecision.count({ where: { taskId: { in: ids } } });
        const realWork = await db.testQuestionAssessment.count({
          where: { taskId: { in: ids }, OR: [{ status: { notIn: ['ABANDONED', 'DRAFT'] } }, { marks: { not: null } }, { versions: { some: {} } }, { draftChanges: { some: {} } }] },
        });
        preparedOnly = decisions === 0 && realWork === 0;
      }
    }
    return { status: sub.status, assignments, markings, questionTasks, reviews, withdrawals, published: sub.publicationId !== null, preparedOnly };
  }
}

const submissionNotFound = () => new AppError(HttpStatus.NOT_FOUND, 'SUBMISSION_NOT_FOUND', 'Submission not found.');
