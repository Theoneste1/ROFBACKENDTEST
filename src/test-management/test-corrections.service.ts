/**
 * Administrator test corrections (owner 2026-11-28): "Administrators and Super Administrators edit every setting of a test,
 * whatever its stage — before submissions, after some or all, after marking started, after marking finished."
 *
 * One change set: { title, subjectId, division, answerFormat, opensAt, closesAt, maxMarks, questions } (each optional; the
 * questions are the WHOLE list in its new order — existing ones by id, new ones without). Two routes share one analysis:
 *   POST /admin/tests/:id/corrections/preview  → what changes, who is affected, what blocks it (nothing is written);
 *   POST /admin/tests/:id/corrections          → applies it, in one transaction, with the same analysis.
 *
 * Students' work is never touched: submissions, their versions, answer pages and files are not written at all. Marks are
 * never rewritten either. When a maximum changes after marking (owner: scale proportionally), NEW versions are added and
 * the old ones stay as history:
 *   - question marking: each current decision of the question is superseded by an ADJUSTED decision with the scaled marks
 *     (reason recorded); an approved or published paper gets a new COMPOSED final marking from its current decisions;
 *   - paper marking: each approved or published paper gets a new ADJUSTMENT final marking with the scaled marks, every
 *     change logged (TestMarkChange, old → new, with the reason); the earlier markings stay.
 * Results and rankings read the final marking, so they follow at once. A question's wording, once students have submitted,
 * is versioned (TestQuestionPromptHistory keeps the wording they answered).
 *
 * Refused, with the reason in the preview: changing the maximum of a question (or a question-less test) while marking of
 * it is in progress (a marker holds marks not yet decided: finish, return or release first); adding or removing a question
 * once marking has started (its marks would be missing, or marks would be lost).
 *
 * Who: Administrators and Super Administrators only (403 ADMIN_ONLY for anyone else, whatever the permission says). After
 * submissions every change needs a reason (3–500 characters) and `confirm: true` once the preview was shown. Audited
 * TEST_CORRECTED with every value before and after, the reason, and the rescaled papers.
 */
import { randomUUID } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import { isAdmin } from '../common/access/roles.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { DivisionsService } from '../divisions/divisions.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { composeFinalMarking, lockedNow } from './question/question-store.js';
import { LOCKED_FIELD_WORDS } from './submission-rules.js';
import { MAX_QUESTIONS, assertQuestionMarks, assertWindow, nextOriginalClosesAt } from './test-rules.js';
import { TestsService, lockTest } from './tests.service.js';
import { hundredths, sameMarks, sumMarks, toMarks, toMarks0, type MarksValue } from './marks.js';

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 15_000, timeout: 60_000 } as const;

export interface CorrectionQuestion { id?: string; prompt: string; maxMarks: number }
export interface CorrectionChanges {
  title?: string; subjectId?: string; division?: string; answerFormat?: 'UPLOAD_ONLY' | 'TYPED_ONLY' | 'BOTH';
  opensAt?: string; closesAt?: string; maxMarks?: number; questions?: CorrectionQuestion[];
}
export interface CorrectionRequest extends CorrectionChanges { reason?: string; confirm?: boolean }

export interface Blocker { code: string; message: string; count: number }
export interface Change { field: string; label: string; before: unknown; after: unknown }
export interface QuestionRescale { questionId: string; order: number; from: number; to: number; marked: number }
export interface PaperRescale { submissionId: string; publicCode: string; status: string; before: number | null; after: number | null }

const SETTING_LABELS: Record<string, string> = { title: 'title', ...LOCKED_FIELD_WORDS };
/** Paper-marking states in which a marker holds marks not yet decided. */
const PAPER_IN_PROGRESS = ['MARKING_IN_PROGRESS', 'MARKED', 'RETURNED', 'AWAITING_SECOND_MARKING'];
/** Question-task states in which marks exist that are not yet a decision. */
const TASK_IN_PROGRESS = ['IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'AWAITING_SECOND'];

/**
 * Proportional scaling (owner 2026-11-28), to two decimals (owner 2026-11-29: marks may have two decimals): rounded half
 * up, never above the new maximum. Computed in whole hundredths with integer arithmetic, so it is exact.
 */
export function scaleMarks(marks: MarksValue, from: number, to: number): number {
  if (from <= 0) return 0;
  const h = hundredths(toMarks0(marks));
  const scaled = Math.floor((2 * h * to + from) / (2 * from));   // round half up of h * to / from
  return Math.min(to * 100, Math.max(0, scaled)) / 100;
}

const adminOnly = () => new AppError(HttpStatus.FORBIDDEN, 'ADMIN_ONLY', 'Only an Administrator can make this change to a test.');

@Injectable()
export class TestCorrectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tests: TestsService,
    private readonly audit: AuditService,
    private readonly divisions: DivisionsService,
  ) {}

  async preview(testId: string, changes: CorrectionChanges, user: AuthUser) {
    if (!isAdmin(user)) throw adminOnly();
    await this.tests.loadInScope(testId, user);
    await this.validateInputs(changes);
    return this.prisma.$transaction(async (tx) => {
      const plan = await this.plan(tx, testId, changes);
      return this.view(plan);
    }, TX);
  }

  async apply(testId: string, req: CorrectionRequest, user: AuthUser) {
    if (!isAdmin(user)) throw adminOnly();
    await this.tests.loadInScope(testId, user);
    await this.validateInputs(req);
    const reason = req.reason?.trim() ?? '';
    await this.prisma.$transaction(async (tx) => {
      const plan = await this.plan(tx, testId, req);
      if (plan.changes.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGES', 'Nothing to change.');
      if (plan.blockers.length) {
        throw new AppError(HttpStatus.CONFLICT, 'CORRECTION_BLOCKED', plan.blockers.map((b) => b.message).join(' '), { blockers: plan.blockers });
      }
      if (plan.submitted > 0) {
        if (reason.length < 3) throw new AppError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED', 'Students have already submitted to this test: give the reason for the change (at least 3 characters).');
        if (req.confirm !== true) {
          throw new AppError(HttpStatus.CONFLICT, 'CONFIRMATION_REQUIRED', 'Students have already submitted to this test. Review what the change affects, then confirm it.', this.view(plan));
        }
      }
      await this.write(tx, plan, user, reason);
    }, TX);
    return this.tests.detail(testId);
  }

  // ── Analysis (the same for the preview and the change) ────────────────────────────────────────────────────────

  private async validateInputs(c: CorrectionChanges) {
    if (c.division !== undefined) await this.divisions.assertTestLevel(c.division);
    if (c.subjectId !== undefined) await this.tests.requireSubject(c.subjectId);
    if (c.questions) {
      if (c.questions.length > MAX_QUESTIONS) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY_QUESTIONS', `A test can have at most ${MAX_QUESTIONS} questions.`);
      }
      const ids = c.questions.map((q) => q.id).filter((x): x is string => !!x);
      if (new Set(ids).size !== ids.length) throw new AppError(HttpStatus.BAD_REQUEST, 'QUESTIONS_MISMATCH', 'A question appears twice in the list.');
    }
  }

  private async plan(tx: Tx, testId: string, c: CorrectionChanges) {
    const test = await lockTest(tx, testId);
    const questions = await tx.testQuestion.findMany({ where: { testId }, orderBy: { order: 'asc' }, select: { id: true, order: true, prompt: true, maxMarks: true, promptVersion: true } });
    const submitted = await tx.testSubmission.count({ where: { testId } });
    const [{ started }] = await tx.$queryRaw<Array<{ started: boolean }>>`SELECT question_marking_started(${testId}) AS "started"`;
    const statusRows = await tx.testSubmission.groupBy({ by: ['status'], where: { testId }, _count: { _all: true } });
    const byStatus = Object.fromEntries(statusRows.map((r) => [r.status, r._count._all])) as Record<string, number>;
    const finished = (byStatus.APPROVED ?? 0) + (byStatus.PUBLISHED ?? 0);

    const changes: Change[] = [];
    const settings: Record<string, unknown> = {};
    const iso = (d: Date) => d.toISOString();
    const setting = (field: string, before: unknown, after: unknown, value: unknown = after) => {
      if (after === undefined || after === before) return;
      changes.push({ field, label: SETTING_LABELS[field] ?? field, before, after });
      settings[field] = value;
    };
    setting('title', test.title, c.title?.trim());
    setting('subjectId', test.disciplineId, c.subjectId);
    setting('division', test.division, c.division);
    setting('answerFormat', test.answerFormat, c.answerFormat);
    setting('opensAt', iso(test.opensAt), c.opensAt && iso(new Date(c.opensAt)), c.opensAt && new Date(c.opensAt));
    setting('closesAt', iso(test.closesAt), c.closesAt && iso(new Date(c.closesAt)), c.closesAt && new Date(c.closesAt));
    assertWindow(c.opensAt ? new Date(c.opensAt) : test.opensAt, c.closesAt ? new Date(c.closesAt) : test.closesAt);

    // Questions: the whole new list (or the current one), matched by id.
    const byId = new Map(questions.map((q) => [q.id, q]));
    const list = c.questions ?? questions.map((q) => ({ id: q.id, prompt: q.prompt, maxMarks: q.maxMarks }));
    for (const q of list) {
      if (q.id && !byId.has(q.id)) throw new AppError(HttpStatus.BAD_REQUEST, 'QUESTIONS_MISMATCH', 'A question in the list is not part of this test. Reload the test and try again.');
      if (!Number.isInteger(q.maxMarks) || q.maxMarks < 1) throw new AppError(HttpStatus.BAD_REQUEST, 'MARKS_INVALID', 'Each question needs whole marks of at least 1.');
      if (!q.prompt?.trim()) throw new AppError(HttpStatus.BAD_REQUEST, 'PROMPT_REQUIRED', 'Each question needs its wording.');
    }
    const keptIds = new Set(list.map((q) => q.id).filter(Boolean));
    const removed = questions.filter((q) => !keptIds.has(q.id));
    const added = list.filter((q) => !q.id);
    const reordered = list.some((q, i) => q.id && byId.get(q.id)!.order !== i + 1);
    const reworded = list.filter((q) => q.id && byId.get(q.id)!.prompt !== q.prompt.trim());
    const rescaled: QuestionRescale[] = [];
    list.forEach((q, i) => {
      const old = q.id ? byId.get(q.id)! : null;
      if (old && old.maxMarks !== q.maxMarks) rescaled.push({ questionId: old.id, order: i + 1, from: old.maxMarks, to: q.maxMarks, marked: 0 });
    });
    const sum = list.reduce((a, q) => a + q.maxMarks, 0);
    const newMax = list.length > 0 ? (c.maxMarks ?? sum) : (c.maxMarks ?? test.maxMarks);
    if (list.length > 0 && newMax !== sum) {
      throw new AppError(HttpStatus.CONFLICT, 'QUESTION_MARKS_MISMATCH', `The questions total ${sum} marks, so the test is out of ${sum}, not ${newMax}. Change the question marks: the maximum follows their total.`, { maxMarks: newMax, questionMarks: sum });
    }
    if (list.length > 0 || test.status === 'PUBLISHED') assertQuestionMarks(test.status, newMax, list.map((q) => q.maxMarks));
    if (c.questions) {
      if (removed.length) changes.push({ field: 'questions.removed', label: 'questions removed', before: removed.map((q) => q.order), after: null });
      if (added.length) changes.push({ field: 'questions.added', label: 'questions added', before: null, after: added.length });
      if (reordered) changes.push({ field: 'questions.order', label: 'order of the questions', before: questions.map((q) => q.order), after: list.map((q) => (q.id ? byId.get(q.id)!.order : null)) });
      for (const q of reworded) changes.push({ field: `questions.${q.id}.prompt`, label: `wording of question ${byId.get(q.id!)!.order}`, before: byId.get(q.id!)!.prompt, after: q.prompt.trim() });
      for (const r of rescaled) changes.push({ field: `questions.${r.questionId}.maxMarks`, label: `marks of question ${byId.get(r.questionId)!.order}`, before: r.from, after: r.to });
    }
    if (newMax !== test.maxMarks) changes.push({ field: 'maxMarks', label: 'maximum marks', before: test.maxMarks, after: newMax });

    // What marking holds today, for the questions (or the whole test) whose maximum changes.
    const blockers: Blocker[] = [];
    const papers: PaperRescale[] = [];
    let decisions = 0;
    const testRescale = newMax !== test.maxMarks && questions.length === 0 && list.length === 0;
    if (started && (removed.length || added.length)) {
      blockers.push({ code: 'QUESTION_COUNT_AFTER_MARKING', count: removed.length + added.length,
        message: 'Marking has started on this test, so questions can no longer be added or removed: marks would be missing for a new question, or lost for a removed one. Change the marks, wording or order instead.' });
    }
    if (started && (rescaled.length || testRescale)) {
      const qids = rescaled.map((r) => r.questionId);
      if (test.markingMode === 'QUESTION') {
        const busy = await tx.testQuestionTask.count({ where: { questionId: { in: qids }, status: { in: TASK_IN_PROGRESS as never } } });
        if (busy) blockers.push({ code: 'MARKING_IN_PROGRESS', count: busy, message: `${busy} marking task(s) of the changed questions are being marked or reviewed. Wait until they are decided, or return or release them, then change the marks.` });
        const current = await tx.testQuestionDecision.findMany({
          where: { supersededAt: null, task: { questionId: { in: qids }, round: 'FIRST' } },
          select: { marks: true, task: { select: { questionId: true } } },
        });
        decisions = current.length;
        for (const r of rescaled) r.marked = current.filter((d) => d.task.questionId === r.questionId).length;
      } else {
        const busy = (await tx.testSubmission.count({ where: { testId, status: { in: PAPER_IN_PROGRESS as never } } }))
          + (await tx.testMarking.count({ where: { submission: { testId }, status: 'DRAFT', kind: { not: 'COMPOSED' }, OR: [{ totalMarks: { not: null } }, { scores: { some: { marks: { not: null } } } }] } }));
        if (busy) blockers.push({ code: 'MARKING_IN_PROGRESS', count: busy, message: `${busy} paper(s) are being marked or wait for a decision. Wait until their marks are approved, or return them, then change the marks.` });
      }
      // The papers whose final (approved or published) marks are rescaled.
      const finals = await tx.testSubmission.findMany({
        where: { testId, status: { in: ['APPROVED', 'PUBLISHED'] }, finalMarkingId: { not: null } },
        orderBy: { publicCode: 'asc' },
        select: { id: true, publicCode: true, status: true, finalMarking: { select: { totalMarks: true, scores: { select: { questionId: true, marks: true } } } } },
      });
      const ratio = new Map(rescaled.map((r) => [r.questionId, r]));
      for (const f of finals) {
        const m = f.finalMarking!;
        let after: number | null;
        if (testRescale) after = m.totalMarks === null ? null : scaleMarks(m.totalMarks, test.maxMarks, newMax);
        else after = sumMarks(m.scores.map((s) => (s.marks === null ? 0 : (ratio.has(s.questionId) ? scaleMarks(s.marks, ratio.get(s.questionId)!.from, ratio.get(s.questionId)!.to) : toMarks0(s.marks)))));
        if (testRescale || m.scores.some((s) => ratio.has(s.questionId))) {
          for (const s of m.scores) if (test.markingMode !== 'QUESTION' && ratio.has(s.questionId) && s.marks !== null) ratio.get(s.questionId)!.marked += 1;
          papers.push({ submissionId: f.id, publicCode: f.publicCode, status: f.status, before: toMarks(m.totalMarks), after });
        }
      }
    }
    return {
      test, questions, list, byId, submitted, started, finished, byStatus, changes, settings, removed, added, reordered, reworded,
      rescaled, newMax, testRescale, blockers, papers, decisions,
    };
  }

  private view(p: Awaited<ReturnType<TestCorrectionsService['plan']>>) {
    const effects: string[] = [];
    const published = p.papers.filter((x) => x.status === 'PUBLISHED').length;
    if (p.submitted === 0) effects.push('No student has submitted yet: the change applies as an ordinary edit.');
    else effects.push(`${p.submitted} student(s) have submitted. Their answers, pages and files are not changed.`);
    if (p.settings.subjectId) effects.push('The subject changes: Head Coaches and coaches of the new subject manage and mark it from now on; work already done is kept.');
    if (p.settings.division) effects.push('The level changes: it decides which students can still answer; papers already submitted stay.');
    if (p.settings.answerFormat) effects.push('The answer format changes for answers from now on; answers already submitted are kept as they are.');
    if (p.settings.closesAt || p.settings.opensAt) effects.push('The dates change: answers already submitted stay valid.');
    if (p.reworded.length && p.submitted) effects.push('The wording they answered is kept in the question history; markers see the corrected wording.');
    if (p.rescaled.length || p.testRescale) {
      if (p.started) effects.push(`Marks are scaled proportionally to the new maximum (rounded to whole marks): ${p.papers.length} paper(s) with final marks get new final marks${published ? `, ${published} of them already published (students see the new marks)` : ''}. The earlier marks stay in the history.`);
      else effects.push('No marking has started: nothing to rescale.');
    }
    return {
      changes: p.changes,
      submissions: p.submitted,
      markingStarted: p.started,
      markingFinished: p.finished,
      statuses: p.byStatus,
      significant: p.submitted > 0 && p.changes.length > 0,
      reasonRequired: p.submitted > 0,
      rescale: p.started ? { questions: p.rescaled, decisions: p.decisions, papers: p.papers.length, published, sample: p.papers.slice(0, 20) } : null,
      effects,
      blockers: p.blockers,
    };
  }

  // ── The change ──────────────────────────────────────────────────────────────────────────────────────────────

  private async write(tx: Tx, p: Awaited<ReturnType<TestCorrectionsService['plan']>>, user: AuthUser, reason: string) {
    const t = await lockedNow(tx);   // database time, as every marking record
    const testId = p.test.id;
    const set = (k: string, v: string) => tx.$executeRaw`SELECT set_config(${k}, ${v}, true)`;
    if (p.submitted > 0) {
      await set('rof.question_structure_correction', 'on');
      await set('rof.question_wording_correction', 'on');
      if (p.started) await set('rof.admin_mark_rescale', 'on');
    }
    // Settings.
    const s = p.settings;
    const closesAt = s.closesAt as Date | undefined;
    await tx.test.update({
      where: { id: testId },
      data: {
        ...(s.title !== undefined && { title: s.title as string }),
        ...(s.subjectId !== undefined && { disciplineId: s.subjectId as string }),
        ...(s.division !== undefined && { division: s.division as string }),
        ...(s.answerFormat !== undefined && { answerFormat: s.answerFormat as never }),
        ...(s.opensAt !== undefined && { opensAt: s.opensAt as Date }),
        ...(closesAt && { closesAt, originalClosesAt: nextOriginalClosesAt(p.test, closesAt) }),
        ...(p.newMax !== p.test.maxMarks && { maxMarks: p.newMax }),
      },
    });
    // Questions: wording (versioned after submissions), then order and marks (two passes: no unique clash), then removed and added.
    for (const q of p.reworded) {
      const old = p.byId.get(q.id!)!;
      if (p.submitted > 0) {
        await tx.testQuestionPromptHistory.create({ data: { id: randomUUID(), questionId: old.id, version: old.promptVersion, prompt: old.prompt, validFrom: null, validTo: t, changedById: user.id, reason } });
      }
      await tx.testQuestion.update({ where: { id: old.id }, data: { prompt: q.prompt.trim(), ...(p.submitted > 0 && { promptVersion: old.promptVersion + 1 }) } });
    }
    const kept = p.list.filter((q) => q.id);
    if (p.reordered || p.rescaled.length || p.removed.length || p.added.length) {
      for (const [i, q] of kept.entries()) await tx.testQuestion.update({ where: { id: q.id }, data: { order: 10_000 + i } });
      if (p.removed.length) await tx.testQuestion.deleteMany({ where: { id: { in: p.removed.map((q) => q.id) } } });
      for (const [i, q] of p.list.entries()) {
        if (q.id) await tx.testQuestion.update({ where: { id: q.id }, data: { order: i + 1, maxMarks: q.maxMarks } });
        else await tx.testQuestion.create({ data: { testId, order: i + 1, prompt: q.prompt.trim(), maxMarks: q.maxMarks } });
      }
    }
    // Marks after marking: new versions, scaled (owner 2026-11-28).
    const rescaledPapers = p.started && (p.rescaled.length || p.testRescale) ? await this.rescale(tx, p, user, reason, t) : [];
    if (p.submitted > 0) {
      await set('rof.question_structure_correction', '');
      await set('rof.question_wording_correction', '');
      await set('rof.admin_mark_rescale', '');
    }
    await this.audit.log({
      actorId: user.id, actorRole: user.role, action: 'TEST_CORRECTED', entity: 'Test', entityId: testId,
      metadata: {
        subjectId: (s.subjectId as string | undefined) ?? p.test.disciplineId, reason: reason || null, status: p.test.status,
        submissions: p.submitted, markingStarted: p.started,
        changes: p.changes.map((c) => ({ field: c.field, before: c.before, after: c.after })),
        ...(rescaledPapers.length && { rescaled: rescaledPapers }),
      },
    }, tx);
  }

  /** Scale the marks of the changed questions (or of a question-less test) as new versions; returns each paper's totals. */
  private async rescale(tx: Tx, p: Awaited<ReturnType<TestCorrectionsService['plan']>>, user: AuthUser, reason: string, t: Date) {
    const testId = p.test.id;
    const ratio = new Map(p.rescaled.map((r) => [r.questionId, r]));
    const out: Array<{ submissionId: string; before: number | null; after: number | null }> = [];
    if (p.test.markingMode === 'QUESTION') {
      const current = await tx.testQuestionDecision.findMany({
        where: { supersededAt: null, task: { questionId: { in: [...ratio.keys()] }, round: 'FIRST' } },
        select: { id: true, taskId: true, cycle: true, marks: true, task: { select: { questionId: true, submissionId: true, currentCycle: true } } },
      });
      // An ADJUSTED decision names a review cycle (CHECK TestQuestionDecision_cycle): the replaced one's, else the task's (at least 1).
      for (const d of current) {
        const r = ratio.get(d.task.questionId)!;
        const marks = scaleMarks(d.marks, r.from, r.to);
        await tx.testQuestionDecision.update({ where: { id: d.id }, data: { supersededAt: t, supersededById: user.id, supersedeReason: reason } });
        await tx.testQuestionDecision.create({ data: { id: randomUUID(), taskId: d.taskId, cycle: d.cycle ?? Math.max(1, d.task.currentCycle), source: 'ADJUSTED', marks, sourceVersionId: null, reason: `Maximum changed from ${r.from} to ${r.to}: ${reason}`, decidedById: user.id, decidedAt: t } });
      }
      // Approved and published papers: a new COMPOSED final marking from the current decisions.
      for (const paper of p.papers) {
        const sub = await tx.testSubmission.findUniqueOrThrow({ where: { id: paper.submissionId }, select: { currentVersionId: true } });
        const finalId = await composeFinalMarking(tx, paper.submissionId, testId, sub.currentVersionId, user.id, t);
        await tx.testSubmission.update({ where: { id: paper.submissionId }, data: { finalMarkingId: finalId, updatedAt: t } });
        const m = await tx.testMarking.findUniqueOrThrow({ where: { id: finalId }, select: { totalMarks: true } });
        out.push({ submissionId: paper.submissionId, before: paper.before, after: toMarks(m.totalMarks) });
      }
      return out;
    }
    // Paper marking: each approved or published paper gets a new ADJUSTMENT final marking, every change logged.
    for (const paper of p.papers) {
      const sub = await tx.testSubmission.findUniqueOrThrow({
        where: { id: paper.submissionId },
        select: { currentVersionId: true, finalMarkingId: true, finalMarking: { select: { id: true, versionId: true, totalMarks: true, comment: true, scores: { select: { questionId: true, marks: true, comment: true } } } } },
      });
      const base = sub.finalMarking!;
      const scores = base.scores.map((s) => {
        const r = ratio.get(s.questionId);
        return { ...s, marks: s.marks === null ? null : !r ? toMarks0(s.marks) : scaleMarks(s.marks, r.from, r.to) };
      });
      const total = p.testRescale
        ? (base.totalMarks === null ? null : scaleMarks(base.totalMarks, p.test.maxMarks, p.newMax))
        : sumMarks(scores.map((s) => s.marks));
      const id = randomUUID();
      await tx.testMarking.create({ data: { id, submissionId: paper.submissionId, kind: 'ADJUSTMENT', markerId: user.id, versionId: base.versionId, status: 'DRAFT', comment: base.comment, createdAt: t, updatedAt: t } });
      if (scores.length) await tx.testMarkingScore.createMany({ data: scores.map((s) => ({ id: randomUUID(), markingId: id, questionId: s.questionId, marks: s.marks, comment: s.comment, updatedAt: t })) });
      const changed = p.testRescale
        ? [{ questionId: null as string | null, oldMarks: toMarks(base.totalMarks), newMarks: total }]
        : base.scores.map((s, i) => ({ questionId: s.questionId as string | null, oldMarks: toMarks(s.marks), newMarks: scores[i].marks })).filter((c) => !sameMarks(c.oldMarks, c.newMarks));
      if (changed.length) {
        await tx.testMarkChange.createMany({ data: changed.map((c) => ({ id: randomUUID(), markingId: id, questionId: c.questionId, oldMarks: c.oldMarks, newMarks: c.newMarks, changedById: user.id, changedByRole: user.role, reason: `Maximum changed: ${reason}`, createdAt: t })) });
      }
      await tx.testMarking.update({ where: { id }, data: { totalMarks: total, status: 'APPROVED', submittedAt: t, approvedAt: t, updatedAt: t } });
      await tx.testSubmission.update({ where: { id: paper.submissionId }, data: { finalMarkingId: id, updatedAt: t } });
      out.push({ submissionId: paper.submissionId, before: toMarks(base.totalMarks), after: total });
    }
    return out;
  }
}
