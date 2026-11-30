/**
 * Marks without approval (owner 2026-11-30, src/test-management/auto-approve.ts) on PostgreSQL, through the real routes:
 *   - question marking: a coach's submitted question is APPROVED_AS_MARKED at once (decided by that coach); when every
 *     question is in, the paper is APPROVED with a COMPOSED final marking; nothing is published to the student;
 *   - paper marking: a coach's submitted FIRST marking makes the paper APPROVED with that marking final, with a review
 *     row and an audit entry marked automatic; the Head Coach can still unlock it;
 *   - MARKS_AUTO_APPROVE=false restores the approval step.
 */
import { randomUUID } from 'node:crypto';

import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('Marks without approval (owner 2026-11-30) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, cx: string, sj: string, sj2: string;
  let maths: string, physics: string, xId: string, stJ: string, stJ2: string;
  let qTest: string, pTest: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const T = '/api/v1/admin/tests';
  const ME = '/api/v1/me/tests';
  const MT = '/api/v1/marking/tasks';
  const MK = '/api/v1/marking';
  const QM = (id: string) => `${T}/${id}/question-marking`;
  const M = (id: string) => `${T}/${id}/marking`;
  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) =>
    http().post(`${ME}/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'My answers' }).expect(201);
  const paperOf = (testId: string, studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
  const task = (testId: string, studentId: string, order: number) =>
    p().testQuestionTask.findFirstOrThrow({ where: { submission: { testId, studentId }, question: { order }, round: 'FIRST' } });
  const newTest = async (title: string, subjectId: string, questions: number[]) => {
    const res = await http().post(T).set(bearer(admin)).send({
      title, subjectId, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: questions.reduce((a, b) => a + b, 0),
      questions: questions.map((m, i) => ({ prompt: `Question ${i + 1} of ${title}`, maxMarks: m })),
    }).expect(201);
    const id = res.body.id as string;
    await http().put(`${T}/${id}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`${T}/${id}/publish`).set(bearer(admin)).expect(200);
    return id;
  };
  const markQ = async (testId: string, studentId: string, order: number, marks: number) => {
    const code = (await paperOf(testId, studentId)).publicCode;
    await http().post(`${MT}/${code}/q${order}/claim`).set(bearer(cx)).send({}).expect(200);
    await http().post(`${MT}/${code}/q${order}/submit`).set(bearer(cx)).send({ marks }).expect(200);
  };

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.QUESTION_MARKING_ENABLED = 'true';
    process.env.MARKS_AUTO_APPROVE = 'true';
    ctx = await createTestApp();
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS_AA', name: 'Physics', sortOrder: 2 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    const hmId = await mk('aa.head', 'HEAD_COACH');
    for (const d of [maths, physics]) await p().programmeMembership.create({ data: { userId: hmId, disciplineId: d, source: 'MANUAL' } });
    xId = await mk('aa.x', 'MENTOR');
    stJ = ctx.ids.studentJunior; stJ2 = ctx.ids.studentJunior2;
    admin = await login(ctx, 'admin');
    hm = await login(ctx, 'aa.head');
    cx = await login(ctx, 'aa.x');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2');
    for (const subjectId of [maths, physics]) await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: xId, subjectId }).expect(201);

    qTest = await newTest('Maths auto', maths, [10, 5]);
    await http().patch(`${QM(qTest)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    for (const q of await p().testQuestion.findMany({ where: { testId: qTest } })) {
      await http().put(`${QM(qTest)}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    }
    await submit(sj, qTest); await submit(sj2, qTest);
    await closeNow(qTest);
    await http().post(`${QM(qTest)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);

    pTest = await newTest('Physics auto', physics, [10, 15]);
    await submit(sj, pTest); await submit(sj2, pTest);
    await closeNow(pTest);
    await http().post(`${M(pTest)}/distribute`).set(bearer(admin)).send({ coachIds: [xId] }).expect(200);
  }, 180_000);
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    process.env.MARKS_AUTO_APPROVE = 'false';
    await ctx?.app.close();
  });

  it('question marking: each submitted question is approved at once; the paper is APPROVED with the composed total when all are in; nothing is published', async () => {
    await markQ(qTest, stJ, 1, 7.5);
    const t1 = await task(qTest, stJ, 1);
    expect(t1.status).toBe('APPROVED');
    const d = await p().testQuestionDecision.findMany({ where: { taskId: t1.id } });
    expect(d.map((x) => [x.source, Number(x.marks), x.decidedById, x.supersededAt])).toEqual([['APPROVED_AS_MARKED', 7.5, xId, null]]);
    expect((await p().testTaskEvent.findMany({ where: { taskId: t1.id }, orderBy: { createdAt: 'asc' } })).map((e) => e.action).slice(-2)).toEqual(['SUBMITTED', 'APPROVED']);
    expect((await paperOf(qTest, stJ)).status).not.toBe('APPROVED');       // one question still to mark
    await markQ(qTest, stJ, 2, 0);
    const paper = await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId: qTest, studentId: stJ } }, select: { status: true, publicationId: true, finalMarking: { select: { kind: true, totalMarks: true } } } });
    expect([paper.status, paper.publicationId, paper.finalMarking!.kind, Number(paper.finalMarking!.totalMarks)]).toEqual(['APPROVED', null, 'COMPOSED', 7.5]);
    // Nothing awaits the Head Coach.
    expect(await p().testQuestionTask.count({ where: { submission: { testId: qTest }, status: 'SUBMITTED' } })).toBe(0);
    // The student sees no result until it is published.
    expect((await http().get(`/api/v1/me/test-results/${qTest}`).set(bearer(sj))).status).toBe(404);
  });

  it('paper marking: the first marking is final at once (review + audit marked automatic); the Head Coach can still unlock it', async () => {
    const pq = (await p().testQuestion.findMany({ where: { testId: pTest }, orderBy: { order: 'asc' } })).map((q) => q.id);
    const code = (await paperOf(pTest, stJ)).publicCode;
    await http().post(`${MK}/submissions/${code}/marking/submit`).set(bearer(cx)).send({ scores: [{ questionId: pq[0], marks: 7 }, { questionId: pq[1], marks: 9.25 }] }).expect(200);
    const sub = await p().testSubmission.findUniqueOrThrow({ where: { id: (await paperOf(pTest, stJ)).id }, select: { id: true, status: true, publicationId: true, finalMarking: { select: { kind: true, status: true, totalMarks: true, markerId: true } } } });
    expect([sub.status, sub.publicationId, sub.finalMarking!.kind, sub.finalMarking!.status, Number(sub.finalMarking!.totalMarks), sub.finalMarking!.markerId]).toEqual(['APPROVED', null, 'FIRST', 'APPROVED', 16.25, xId]);
    expect((await p().testReview.findMany({ where: { submissionId: sub.id } })).map((r) => [r.action, r.actorId])).toEqual([['APPROVED', xId]]);
    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'TEST_MARKING_APPROVED', entityId: sub.id } });
    expect((audit.metadata as any).automatic).toBe(true);
    // The Head Coach (or an Administrator) can still unlock it for a correction.
    await http().post(`${M(pTest)}/submissions/${sub.id}/unlock`).set(bearer(hm)).send({ reason: 'Recheck question 2.' }).expect(200);
    expect((await paperOf(pTest, stJ)).status).toBe('MARKED');
  });

  it('MARKS_AUTO_APPROVE=false brings the approval step back (both modes)', async () => {
    process.env.MARKS_AUTO_APPROVE = 'false';
    try {
      await markQ(qTest, stJ2, 1, 3);
      expect((await task(qTest, stJ2, 1)).status).toBe('SUBMITTED');
      const pq = (await p().testQuestion.findMany({ where: { testId: pTest }, orderBy: { order: 'asc' } })).map((q) => q.id);
      const code = (await paperOf(pTest, stJ2)).publicCode;
      await http().post(`${MK}/submissions/${code}/marking/submit`).set(bearer(cx)).send({ scores: [{ questionId: pq[0], marks: 1 }, { questionId: pq[1], marks: 2 }] }).expect(200);
      expect((await paperOf(pTest, stJ2)).status).toBe('MARKED');
    } finally {
      process.env.MARKS_AUTO_APPROVE = 'true';
    }
  });
});
