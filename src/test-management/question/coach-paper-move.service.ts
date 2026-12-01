/**
 * A marking coach moves a paper that was sent to the wrong test (owner 2026-11-29: "I am marking Physics and find a paper
 * that should have been submitted to Computing — I should be able to move it to where it is supposed to be"). Detected
 * BEFORE the paper is marked.
 *
 * Who: a Coach or Head Coach who may mark the paper's subject (can_mark_subject) AND is a marker of at least one question
 * of the paper's test (question-level marking). Administrators use their own reassignment (unchanged).
 * What (owner 2026-11-29, "Any coach discards + moves"): any question-marked paper whose result is not published and that
 * is not marked paper by paper. Holds end at once; the paper's question work — including marks already typed, submitted,
 * returned, approved or decided under the wrong test — is DISCARDED inside the move (rof.admin_paper_move,
 * 20270110000000). The marks are listed before confirming (GET …/move: marksToDiscard) and need { discardMarks: true }
 * (409 MARKS_WOULD_BE_DISCARDED otherwise); every one is kept in the audit entries. The move itself is the Administrator's
 * reassignment (same checks, correction row, TEST_SUBMISSION_REASSIGNED audit with discardedMarks), plus
 * TEST_SUBMISSION_MOVED_BY_MARKER. The coach sees the student's name and school (owner 2026-11-29), never ids or contacts.
 *
 * Owner 2026-12-01 ("Drop marks, keep history"): only the HEAD COACH of the test's programme (and Administrators, on their
 * own reassignment) may drop marks already given; the Head Coach may move any paper of a test in a programme they head,
 * whether or not they mark one of its questions. A plain Coach (or a Head Coach outside their programmes) moves a paper
 * only before any mark is given (409 PAPER_MARKING_STARTED). A FULLY marked paper never moves (409 MARKING_STARTED).
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import { AccessService } from '../../common/access/access.service.js';
import { isCoach, isHeadCoach, unsupportedRole } from '../../common/access/roles.js';
import type { AuthUser } from '../../common/auth-user.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { assertBlind } from '../marking-rules.js';
import { mayMark } from '../marker-reach.js';
import { SubmissionReassignmentService } from '../submission-reassignment.service.js';
import { QuestionMarkerService, parseRef } from './question-marker.service.js';
import { qmErrors } from './question-rules.js';


@Injectable()
export class CoachPaperMoveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marker: QuestionMarkerService,
    private readonly reassignment: SubmissionReassignmentService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  /** GET /marking/tasks/:code/:ref/move — where this paper can go, whether it can move (blocked: why not) and the marks it discards. */
  async options(user: AuthUser, code: string, ref: string) {
    const p = await this.authorise(user, code, ref);
    const out = { code, ...(await this.candidate(p.submissionId)), ...(await this.reassignment.destinationsForMarker(p.submissionId, p.mayDropMarks)) };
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

  /** POST /marking/tasks/:code/:ref/move { testId, level, reason, discardMarks? }. */
  async move(user: AuthUser, code: string, ref: string, dto: { testId: string; level: string; reason: string; discardMarks?: boolean }) {
    const p = await this.authorise(user, code, ref);
    const who = await this.candidate(p.submissionId);
    const r = await this.prisma.$transaction(async (tx) => {
      // The Administrator's move: L1 of the coach, every holder and every marker whose marks go; the paper; the checks; the
      // question work cleared (marks discarded only with discardMarks); the correction row and its audit.
      const moved = await this.reassignment.moveInTx(tx, p.testId, p.submissionId, { testId: dto.testId, level: dto.level, reason: dto.reason, expectedTestId: p.testId, discardMarks: dto.discardMarks === true, mayDropMarks: p.mayDropMarks }, user);
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'TEST_SUBMISSION_MOVED_BY_MARKER', entity: 'TestSubmission', entityId: p.submissionId,
        metadata: { publicCode: code, question: ref, before: moved.before, after: moved.after, reason: dto.reason, removed: moved.removed ?? {}, discardedMarks: moved.discarded },
      }, tx);
      return moved;
    });
    const out = {
      moved: true, code, ...who,
      to: { testTitle: r.after.testTitle, subjectName: r.after.subjectName, level: r.after.level },
      removedQuestions: r.removed?.tasks ?? 0,
      discardedMarks: r.discarded.length,
      message: `${who.candidateName ? `${who.candidateName}'s paper` : 'Paper'} ${code} moved to "${r.after.testTitle}" (${r.after.subjectName}, ${r.after.level})`
        + `${r.discarded.length ? `; ${r.discarded.length} mark(s) given under the wrong test were discarded` : ''}. It has left your list.`,
    };
    assertBlind(out);
    return out;
  }

  /**
   * The caller marks this test (a Coach or Head Coach who may mark the subject and is a marker of one of its questions), or
   * heads its programme (owner 2026-12-01: the Head Coach, who also may drop marks already given).
   */
  private async authorise(user: AuthUser, code: string, ref: string) {
    this.marker.assertEnabled();
    if (!isCoach(user) && !isHeadCoach(user)) throw unsupportedRole();
    if (!parseRef(ref) || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) throw qmErrors.taskNotFound();
    const rows = await this.prisma.$queryRaw<Array<{ submissionId: string; testId: string; disciplineId: string; markingMode: string }>>`
      SELECT s."id" AS "submissionId", te."id" AS "testId", te."disciplineId", te."markingMode"::text AS "markingMode"
        FROM "TestSubmission" s JOIN "Test" te ON te."id" = s."testId" WHERE s."publicCode" = ${code}`;
    const p = rows[0];
    if (!p) throw qmErrors.taskNotFound();
    // Owner 2026-12-01: the Head Coach of the test's programme (headedProgrammes is empty for everyone else).
    const heads = (await this.access.headedProgrammes(user)).includes(p.disciplineId);
    const marker = heads ? 0 : await this.prisma.testQuestionMarker.count({ where: { coachId: user.id, endedAt: null, question: { testId: p.testId } } });
    if (!heads && (p.markingMode !== 'QUESTION' || marker === 0 || !(await mayMark(this.prisma, user.id, p.disciplineId)))) {
      throw new AppError(HttpStatus.FORBIDDEN, 'MOVE_NOT_ALLOWED', 'You can move only papers of a test you are marking. Ask an Administrator to move this one.');
    }
    return { ...p, mayDropMarks: heads };
  }
}
