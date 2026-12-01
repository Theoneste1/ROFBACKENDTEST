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
 *     copied or deleted. Refused once paper-by-paper marking has started (a marker assignment, a marking, a review), once
 *     the result is published or withdrawn, and once the paper is FULLY MARKED (owner 2026-12-01: every question has its
 *     final mark): those records belong to the original test's questions and maximum and can be neither carried over nor
 *     silently dropped. Question-level marking IN PROGRESS can be dropped (owner 2026-12-01, "Drop marks, keep history"):
 *     with { discardMarks: true } the marks already given are removed from the paper, recorded in the audit log, and the
 *     paper starts fresh in the destination test. Administrators and Head Coaches (their programmes) may drop marks; a
 *     plain Coach only moves a paper before any mark is given. Also refused when the student already has a submission for
 *     the destination test, when the destination does not accept this answer's format, or when the level is not the
 *     destination's.
 * Every correction is audited (TEST_SUBMISSION_REASSIGNED: who, when, before, after, reason; TEST_SUBMISSION_MARKS_DROPPED:
 * the full snapshot of the marks a move dropped).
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
import { toMarks } from './marks.js';

type Tx = Prisma.TransactionClient;

/** One move: the destination, the level, why; discardMarks confirms dropping marks; mayDropMarks false for a plain Coach. */
interface MoveRequest { testId: string; level: string; reason: string; expectedTestId?: string; discardMarks?: boolean; mayDropMarks?: boolean }

/** Why a destination test cannot take this submission (null: it can). */
export type DestinationProblem = 'SAME_TEST' | 'TEST_NOT_PUBLISHED' | 'DUPLICATE_SUBMISSION' | 'FORMAT_MISMATCH' | 'MARKING_STARTED';

const MARKING_STARTED_MESSAGE =
  'This answer is marked paper by paper under its current test, or its result is already published, so it cannot move to '
  + 'another test. You can still correct the level within the same test. Ask an Administrator to withdraw the result or end the '
  + 'paper marking first — or keep it under this test and record the correction in a note.';

/** Owner 2026-12-01: a FULLY marked paper never moves (its final marks would be lost). */
const FULLY_MARKED_MESSAGE =
  'This paper is fully marked: every question already has its final mark, so it cannot move to another test. You can still '
  + 'correct the level within the same test. If it really belongs to another test, ask the Head Coach or an Administrator to '
  + 'return one of its marks first; the paper can then be moved, and the marks already given are dropped (kept in the history).';

/** Owner 2026-12-01: a plain Coach moves a paper only before marking starts. */
const COACH_MARKING_STARTED_MESSAGE =
  'Marking has started on this paper, so only the Head Coach or an Administrator can move it now. They can move it by '
  + 'confirming that the marks already given will be dropped (kept in the history). Ask them to move it.';

/** One mark that moving the paper would discard (owner 2026-11-29): shown before confirming, kept in the audit entry. */
export interface DiscardedMark {
  question: number; round: string; markedBy: string; marks: number | null; state: string; comment: string | null; versions: number;
  /** Plain words, e.g. "Question 2: 4.5 marks by guylain (submitted)". */
  label: string;
}

const DISCARD_REQUIRED_MESSAGE =
  'Marks were already given on this paper under the wrong test. It can be moved by confirming that the marks already given '
  + 'will be dropped (they stay in the history): look at the list, tick the confirmation and move it again.';

/** How many questions of the paper lose marks (owner 2026-12-01: the warning before dropping). */
const questionsWithMarks = (d: DiscardedMark[]) => new Set(d.map((x) => x.question)).size;

/** What already exists that belongs to the original test (any of these blocks a move to another test). */
export interface MarkingState {
  status: string; assignments: number; markings: number; questionTasks: number; reviews: number; withdrawals: number; published: boolean;
  /** Owner 2026-11-29: the paper's question work can be cleared by a move (always, since 20270110000000: marks are discarded). */
  preparedOnly: boolean;
  /** COMPOSED (question-level) final markings and their mark changes; changes still block (an adjusted result). */
  composed: number; composedChanges: number;
  /** The marks a move would discard (owner 2026-11-29: "Any coach discards + moves"). */
  discards: DiscardedMark[];
  /** Owner 2026-12-01: every question has its final mark (APPROVED or PUBLISHED): never moves to another test. */
  fullyMarked: boolean;
}

// Owner 2026-11-29 ("Any coach discards + moves"): question-level work never blocks a move any more — holds end, openings
// are cleared and given marks are DISCARDED (listed first, kept in the audit). Only paper-by-paper marking, a review, a
// withdrawal, a published result or an adjusted COMPOSED result still do.
// Owner 2026-12-01: a FULLY marked paper never moves either (only marking in progress can be dropped).
const markingStarted = (m: MarkingState) =>
  m.fullyMarked || m.published || m.assignments > 0 || m.markings > 0 || m.reviews > 0 || m.withdrawals > 0 || m.composedChanges > 0
  || (m.questionTasks === 0 && m.composed === 0 && m.status !== 'SUBMITTED');

/** Why a move to another test is refused outright (null: it is not). */
function blockedMessage(m: MarkingState): string | null {
  if (!markingStarted(m)) return null;
  const paperWork = m.published || m.withdrawals > 0 || m.assignments > 0 || m.markings > 0 || m.reviews > 0;
  return m.fullyMarked && !paperWork ? FULLY_MARKED_MESSAGE : MARKING_STARTED_MESSAGE;
}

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
      ...(started && { markingStartedMessage: blockedMessage(marking) ?? MARKING_STARTED_MESSAGE }),
      // Owner 2026-12-01 ("Drop marks, keep history"): the warning before a move drops the marks already given.
      fullyMarked: marking.fullyMarked,
      marksWillBeDropped: started ? 0 : questionsWithMarks(marking.discards),
      canDiscard: !started && marking.discards.length > 0,
      // Owner 2026-11-29: the paper's questions are removed when the answer moves to another test; given marks are discarded.
      preparedQuestions: marking.preparedOnly ? marking.questionTasks : 0,
      marksToDiscard: marking.discards,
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
  async reassignMany(dto: { submissionIds: string[]; testId: string; level?: string; reason: string; dryRun?: boolean; discardMarks?: boolean }, user: AuthUser) {
    const ok: Array<{ submissionId: string; publicCode: string; student: string; from: string; to: string; moved: boolean; preparedRemoved: number; marksToDiscard: DiscardedMark[] }> = [];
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
        const one = { testId: dto.testId, level, reason: dto.reason, expectedTestId: s.testId, discardMarks: dto.discardMarks === true };
        const r = await this.prisma.$transaction(async (tx) => {
          const out = await this.correctOne(tx, s.testId, submissionId, one, user, write);
          return out;
        });
        ok.push({ submissionId, publicCode: s.publicCode, student: who ?? '', from: `${r.before.subjectName} · ${r.before.testTitle} · ${r.before.level ?? '—'}`, to: `${r.after.subjectName} · ${r.after.testTitle} · ${r.after.level}`, moved: r.moved, preparedRemoved: r.preparedRemoved, marksToDiscard: r.discarded });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        skipped.push({ submissionId, publicCode: s.publicCode, student: who, code: e.code, message: e.message });
      }
    }
    return { dryRun: !write, ready: ok.length, ok, skipped };
  }

  /** One correction inside the caller's transaction: every check, then (write) the move, its correction row and audit. */
  private async correctOne(tx: Tx, testId: string, submissionId: string, dto: MoveRequest, user: AuthUser, write: boolean) {
    {
      // Question-marking lock order (2026-11-29): L1 of every coach holding a question of this paper, and of every marker
      // whose marks a move would discard, before the paper row.
      if (write) {
        const holders = await tx.testQuestionTask.findMany({ where: { submissionId, holderId: { not: null } }, select: { holderId: true } });
        const markers = await tx.testQuestionAssessment.findMany({ where: { task: { submissionId } }, select: { markerId: true }, distinct: ['markerId'] });
        await lockCoaches(tx, [user.id, ...holders.map((h) => h.holderId), ...markers.map((m) => m.markerId)]);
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
        if (markingStarted(marking)) throw new AppError(HttpStatus.CONFLICT, 'MARKING_STARTED', blockedMessage(marking) ?? MARKING_STARTED_MESSAGE, { ...marking });
        // Owner 2026-12-01: a plain Coach moves a paper only before any mark is given (Head Coaches and Administrators drop them).
        if (marking.discards.length > 0 && dto.mayDropMarks === false) {
          throw new AppError(HttpStatus.CONFLICT, 'PAPER_MARKING_STARTED', COACH_MARKING_STARTED_MESSAGE, { marksWillBeDropped: questionsWithMarks(marking.discards) });
        }
        const answer = { pages: sub.currentVersion?.pageCount ?? 0, typed: !!sub.currentVersion?.typedAnswer };
        if (!formatAccepts(dest.answerFormat, answer)) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'FORMAT_MISMATCH', `The test "${dest.title}" does not accept this kind of answer (${answer.pages > 0 ? 'uploaded pages' : 'a typed answer'}). Choose another test.`, { answerFormat: dest.answerFormat });
        }
        const existing = await tx.testSubmission.findUnique({ where: { testId_studentId: { testId: dest.id, studentId: sub.studentId } }, select: { id: true, publicCode: true } });
        if (existing) {
          throw new AppError(HttpStatus.CONFLICT, 'DUPLICATE_SUBMISSION', `This student already has an answer for "${dest.title}" (${existing.publicCode}). Two answers for one test are not allowed: correct or remove the other one first.`, { submissionId: existing.id, publicCode: existing.publicCode });
        }
        // Owner 2026-11-29: marks given under the wrong test are discarded only on an explicit confirmation.
        if (write && marking.discards.length > 0 && dto.discardMarks !== true) {
          throw new AppError(HttpStatus.CONFLICT, 'MARKS_WOULD_BE_DISCARDED', DISCARD_REQUIRED_MESSAGE, { marksToDiscard: marking.discards });
        }
      }

      const before0 = { testId: sub.test.id, testTitle: sub.test.title, subjectCode: sub.test.discipline.code, subjectName: sub.test.discipline.name, testDivision: sub.test.division, level: sub.level };
      const after0 = { testId: dest.id, testTitle: dest.title, subjectCode: dest.discipline.code, subjectName: dest.discipline.name, testDivision: dest.division, level: dto.level };
      const preparedRemoved = moving && marking.preparedOnly ? marking.questionTasks : 0;
      const discarded = moving ? marking.discards : [];
      if (!write) return { before: before0, after: after0, moved: moving, preparedRemoved, discarded, removed: null };
      // Owner 2026-11-29: the paper's question work under the wrong test goes with the move — holds end, openings and given
      // marks are removed (listed in the audit entry below), then the paper is SUBMITTED again in the correct test.
      // Owner 2026-12-01 ("Drop marks, keep history"): the full record of what is dropped, taken before it goes.
      const snapshot = moving && discarded.length > 0 ? await this.snapshotQuestionWork(tx, sub.id) : null;
      const removed = moving && (preparedRemoved > 0 || marking.composed > 0) ? await this.clearQuestionWork(tx, sub.id, user) : null;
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
        metadata: {
          studentId: sub.studentId, publicCode: sub.publicCode, status: sub.status, before, after, reason: dto.reason, movedTest: moving, markingStarted: markingStarted(marking),
          ...(preparedRemoved > 0 && { preparedQuestionsRemoved: preparedRemoved }),
          ...(discarded.length > 0 && { discardedMarks: discarded }),
          ...(removed && { removed }),
        },
      }, tx);
      if (snapshot) {
        await this.audit.log({
          actorId: user.id, actorRole: user.role, action: 'TEST_SUBMISSION_MARKS_DROPPED', entity: 'TestSubmission', entityId: sub.id,
          metadata: {
            studentId: sub.studentId, publicCode: sub.publicCode, statusBefore: sub.status, before, after, reason: dto.reason,
            questionsWithMarks: questionsWithMarks(discarded), discardedMarks: discarded, ...snapshot, removed,
          },
        }, tx);
      }
      return { before, after, moved: moving, preparedRemoved, discarded, removed };
    }
  }

  /**
   * Remove the paper's question-level work inside a paper move (rof.admin_paper_move; 20270110000000 lets the guards allow
   * it there only): holds end, then decisions, assessment versions and draft changes, paper views, assessments, events,
   * claims, SECOND then FIRST tasks; the paper is projected (SUBMITTED, no final marking), then its COMPOSED markings and
   * their scores go. The caller has locked every holder and marker (L1) and the paper row, and recorded what is discarded.
   */
  private async clearQuestionWork(tx: Tx, submissionId: string, user: AuthUser): Promise<Record<string, number>> {
    const t = new Date();
    await tx.$executeRaw`SELECT set_config('rof.admin_paper_move', 'on', true)`;
    const tasks = await tx.testQuestionTask.findMany({ where: { submissionId }, select: { id: true, round: true } });
    const taskIds = tasks.map((k) => k.id);
    await tx.testQuestionTask.updateMany({ where: { id: { in: taskIds }, status: 'IN_PROGRESS' }, data: { status: 'NOT_STARTED', holderId: null, claimId: null, lockExpiresAt: null, updatedAt: t } });
    const assessmentIds = (await tx.testQuestionAssessment.findMany({ where: { taskId: { in: taskIds } }, select: { id: true } })).map((a) => a.id);
    const claimIds = (await tx.testTaskClaim.findMany({ where: { taskId: { in: taskIds } }, select: { id: true } })).map((c) => c.id);
    const decisions = (await tx.testQuestionDecision.deleteMany({ where: { taskId: { in: taskIds } } })).count;
    const versions = (await tx.testAssessmentVersion.deleteMany({ where: { assessmentId: { in: assessmentIds } } })).count;
    const draftChanges = (await tx.testMarkDraftChange.deleteMany({ where: { assessmentId: { in: assessmentIds } } })).count;
    const paperViews = claimIds.length ? (await tx.testPaperAccess.deleteMany({ where: { claimId: { in: claimIds } } })).count : 0;
    const assessments = (await tx.testQuestionAssessment.deleteMany({ where: { id: { in: assessmentIds } } })).count;
    const events = (await tx.testTaskEvent.deleteMany({ where: { taskId: { in: taskIds } } })).count;
    const claims = (await tx.testTaskClaim.deleteMany({ where: { taskId: { in: taskIds } } })).count;
    const second = (await tx.testQuestionTask.deleteMany({ where: { id: { in: tasks.filter((k) => k.round === 'SECOND').map((k) => k.id) } } })).count;
    const first = (await tx.testQuestionTask.deleteMany({ where: { id: { in: tasks.filter((k) => k.round !== 'SECOND').map((k) => k.id) } } })).count;
    // No questions left: the paper is SUBMITTED again (its projection) and loses its final marking, as a never-marked answer.
    await projectPapers(tx, [submissionId], { id: user.id, role: user.role }, t);
    const composedIds = (await tx.testMarking.findMany({ where: { submissionId, kind: 'COMPOSED' }, select: { id: true } })).map((m) => m.id);
    const scores = composedIds.length ? (await tx.testMarkingScore.deleteMany({ where: { markingId: { in: composedIds } } })).count : 0;
    const composed = composedIds.length ? (await tx.testMarking.deleteMany({ where: { id: { in: composedIds } } })).count : 0;
    // Owner 2026-12-01: mark changes made from the marks report concern the wrong test's questions too (in the snapshot).
    const markChanges = (await tx.markChangeRequest.deleteMany({ where: { submissionId } })).count;
    await tx.$executeRaw`SELECT set_config('rof.admin_paper_move', '', true)`;
    return { tasks: first + second, claims, assessments, versions, draftChanges, decisions, events, paperViews, composedMarkings: composed, composedScores: scores, markChanges };
  }

  /**
   * Owner 2026-12-01 ("Drop marks, keep history"): everything a move drops, in full, for the TEST_SUBMISSION_MARKS_DROPPED
   * audit entry — every assessment (who, status, marks, comment, every submitted version), every decision (who, how,
   * marks, superseded), the marks report changes and the composed result. Names as they are now; ids for reconstruction.
   */
  private async snapshotQuestionWork(tx: Tx, submissionId: string) {
    const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
    const assessments = await tx.testQuestionAssessment.findMany({
      where: { task: { submissionId } }, orderBy: [{ task: { question: { order: 'asc' } } }, { createdAt: 'asc' }],
      select: {
        id: true, status: true, marks: true, comment: true, createdAt: true, updatedAt: true,
        task: { select: { id: true, round: true, cycle: true, status: true, question: { select: { id: true, order: true, maxMarks: true } } } },
        marker: { select: { id: true, username: true } },
        versions: { orderBy: { version: 'asc' }, select: { version: true, marks: true, comment: true, submittedAt: true } },
      },
    });
    const decisions = await tx.testQuestionDecision.findMany({
      where: { task: { submissionId } }, orderBy: { decidedAt: 'asc' },
      select: {
        id: true, source: true, marks: true, reason: true, decidedAt: true, supersededAt: true, supersedeReason: true,
        task: { select: { question: { select: { order: true } } } }, decidedBy: { select: { id: true, username: true } },
      },
    });
    const changes = await tx.markChangeRequest.findMany({
      where: { submissionId }, orderBy: { createdAt: 'asc' },
      select: {
        id: true, status: true, oldMarks: true, newMarks: true, reason: true, createdAt: true, decidedAt: true,
        question: { select: { order: true } }, requestedBy: { select: { id: true, username: true } }, decidedBy: { select: { id: true, username: true } },
      },
    });
    const composed = await tx.testMarking.findMany({ where: { submissionId, kind: 'COMPOSED' }, select: { id: true, status: true, totalMarks: true, approvedAt: true } });
    return {
      droppedAssessments: assessments.map((a) => ({
        id: a.id, question: a.task.question.order, questionId: a.task.question.id, maxMarks: toMarks(a.task.question.maxMarks),
        round: a.task.round, cycle: a.task.cycle, taskStatus: a.task.status, status: a.status, marks: toMarks(a.marks), comment: a.comment,
        markedBy: a.marker.username, markerId: a.marker.id, openedAt: iso(a.createdAt), updatedAt: iso(a.updatedAt),
        versions: a.versions.map((v) => ({ version: v.version, marks: toMarks(v.marks), comment: v.comment, submittedAt: iso(v.submittedAt) })),
      })),
      droppedDecisions: decisions.map((d) => ({
        id: d.id, question: d.task.question.order, source: d.source, marks: toMarks(d.marks), reason: d.reason,
        decidedBy: d.decidedBy?.username ?? null, decidedById: d.decidedBy?.id ?? null, decidedAt: iso(d.decidedAt),
        supersededAt: iso(d.supersededAt), supersedeReason: d.supersedeReason,
      })),
      droppedMarkChanges: changes.map((c) => ({
        id: c.id, question: c.question.order, status: c.status, oldMarks: toMarks(c.oldMarks), newMarks: toMarks(c.newMarks), reason: c.reason,
        requestedBy: c.requestedBy?.username ?? null, decidedBy: c.decidedBy?.username ?? null, at: iso(c.createdAt), decidedAt: iso(c.decidedAt),
      })),
      droppedComposedResults: composed.map((m) => ({ id: m.id, status: m.status, totalMarks: toMarks(m.totalMarks), approvedAt: iso(m.approvedAt) })),
    };
  }

  /**
   * For a marking coach (owner 2026-11-29; the caller checks who may): where this paper can go — the current test and
   * level, the levels, every published test with whether it can take this answer. Never anything about the student.
   */
  async destinationsForMarker(submissionId: string, mayDropMarks: boolean) {
    const s = await this.prisma.testSubmission.findUnique({ where: { id: submissionId }, select: { testId: true } });
    if (!s) throw submissionNotFound();
    const o = await this.optionsUnscoped(s.testId, submissionId);
    // Owner 2026-12-01: a plain Coach moves a paper only before any mark is given.
    const coachBlocked = !o.markingStarted && o.marksToDiscard.length > 0 && !mayDropMarks;
    return {
      current: { test: { id: o.current.test.id, title: o.current.test.title, testLevel: o.current.test.division }, subject: { name: o.current.subject.name }, level: o.current.level },
      levels: o.levels,
      destinations: o.destinations.filter((d) => d.problem !== 'SAME_TEST').map((d) => ({ id: d.id, title: d.title, testLevel: d.division, subject: { name: d.subject.name }, available: d.available, problem: d.problem === 'MARKING_STARTED' ? null : d.problem })),
      // Owner 2026-11-29: why it cannot move at all (paper marking, published result, fully marked), and the marks a move discards.
      blocked: o.markingStarted ? (o.markingStartedMessage ?? MARKING_STARTED_MESSAGE) : coachBlocked ? COACH_MARKING_STARTED_MESSAGE : null,
      marksToDiscard: o.marksToDiscard,
      // Owner 2026-12-01 ("Drop marks, keep history"): marking started, how many questions lose marks, whether this caller may drop them.
      markingStarted: o.markingStarted || o.marksToDiscard.length > 0,
      fullyMarked: o.fullyMarked,
      marksWillBeDropped: o.marksWillBeDropped,
      canDiscard: o.canDiscard && mayDropMarks,
    };
  }

  /** The move itself inside the caller's transaction (every check of an Administrator's move; the caller authorises). */
  moveInTx(tx: Tx, testId: string, submissionId: string, dto: MoveRequest, user: AuthUser) {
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
    // Paper-by-paper markings block a move; COMPOSED ones (question-level results) are cleared with the questions.
    const markings = await db.testMarking.count({ where: { submissionId: sub.id, kind: { not: 'COMPOSED' } } });
    const composed = await db.testMarking.count({ where: { submissionId: sub.id, kind: 'COMPOSED' } });
    const composedChanges = composed ? await db.testMarkChange.count({ where: { marking: { submissionId: sub.id, kind: 'COMPOSED' } } }) : 0;
    const questionTasks = await db.testQuestionTask.count({ where: { submissionId: sub.id } });
    const reviews = await db.testReview.count({ where: { submissionId: sub.id } });
    const withdrawals = await db.testResultWithdrawal.count({ where: { submissionId: sub.id } });
    const discards = questionTasks ? await this.marksToDiscard(db, sub.id) : [];
    return {
      status: sub.status, assignments, markings, questionTasks, reviews, withdrawals, published: sub.publicationId !== null,
      preparedOnly: questionTasks > 0, composed, composedChanges, discards,
      fullyMarked: sub.status === 'APPROVED' || sub.status === 'PUBLISHED',
    };
  }

  /** Every mark given on the paper's questions (typed, saved, submitted, returned, approved or decided), in plain words. */
  private async marksToDiscard(db: Tx | PrismaService, submissionId: string): Promise<DiscardedMark[]> {
    const rows = await db.testQuestionAssessment.findMany({
      where: { task: { submissionId } },
      orderBy: [{ task: { question: { order: 'asc' } } }, { createdAt: 'asc' }],
      select: {
        status: true, marks: true, comment: true,
        task: { select: { round: true, question: { select: { order: true } } } },
        marker: { select: { username: true } },
        versions: { orderBy: { version: 'desc' }, select: { marks: true } },
      },
    });
    const out: DiscardedMark[] = [];
    const STATE: Record<string, string> = { DRAFT: 'typed, not submitted', RETURNED: 'returned to the coach', SUBMITTED: 'submitted', APPROVED: 'approved', SUPERSEDED: 'replaced', ABANDONED: 'typed, then left' };
    for (const a of rows) {
      const marks = toMarks(a.marks) ?? (a.versions.length ? toMarks(a.versions[0].marks) : null);
      if (marks === null && a.versions.length === 0) continue;   // only opened: nothing is lost
      const state = STATE[a.status] ?? a.status.toLowerCase();
      const q = a.task.question.order;
      out.push({
        question: q, round: a.task.round, markedBy: a.marker.username, marks, state, versions: a.versions.length,
        comment: a.comment ? a.comment.slice(0, 120) : null,
        label: `Question ${q}${a.task.round === 'SECOND' ? ' (second marking)' : ''}: ${marks === null ? 'no marks' : `${marks} marks`} by ${a.marker.username} (${state})`,
      });
    }
    const decisions = await db.testQuestionDecision.findMany({
      where: { task: { submissionId } }, orderBy: { decidedAt: 'asc' },
      select: { marks: true, source: true, supersededAt: true, task: { select: { question: { select: { order: true } } } }, decidedBy: { select: { username: true } } },
    });
    for (const d of decisions) {
      const q = d.task.question.order;
      const by = d.decidedBy?.username ?? 'a reviewer';
      const marks = toMarks(d.marks);
      const state = d.supersededAt ? 'earlier decision' : d.source === 'APPROVED_AS_MARKED' ? 'approved' : 'decided';
      out.push({ question: q, round: 'DECISION', markedBy: by, marks, state, versions: 0, comment: null, label: `Question ${q}: ${marks} marks ${state} by ${by}` });
    }
    return out;
  }
}

const submissionNotFound = () => new AppError(HttpStatus.NOT_FOUND, 'SUBMISSION_NOT_FOUND', 'Submission not found.');
