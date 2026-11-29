/**
 * Decimal marks (owner 2026-11-29): the marks a marker gives may have up to two decimals (7.25); the maxima stay whole.
 * Question by question: 2.25 + 7.75 compose to exactly 10; paper by paper: 4.25 + 12.5 = 16.75; results, rankings,
 * report and CSV carry the decimals (as JSON numbers); a correction rescales to two decimals (half up); three decimals
 * or more than the maximum are refused with plain words; the database keeps numeric(7,2) exactly.
 */
import { randomUUID } from 'node:crypto';

import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('Decimal marks (owner 2026-11-29) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, cx: string, sj: string, sj2: string, ss: string;
  let maths: string, hmId: string, xId: string, stJ: string, stJ2: string, stS: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const T = '/api/v1/admin/tests';
  const ME = '/api/v1/me/tests';
  const MT = '/api/v1/marking/tasks';
  const MK = '/api/v1/marking';
  const QM = (id: string) => `${T}/${id}/question-marking`;
  const M = (id: string) => `${T}/${id}/marking`;
  const R = (id: string) => `${T}/${id}/results`;

  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) =>
    http().post(`${ME}/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'My answers' }).expect(201);
  const paperOf = (testId: string, studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
  const taskId = async (testId: string, studentId: string, order: number) =>
    (await p().testQuestionTask.findFirstOrThrow({ where: { submission: { testId, studentId }, question: { order }, round: 'FIRST', cycle: 0 } })).id;
  const total = async (markingId: string) => Number((await p().testMarking.findUniqueOrThrow({ where: { id: markingId } })).totalMarks);
  const publishedTest = async (title: string, mode: 'QUESTION' | 'PAPER') => {
    const res = await http().post(T).set(bearer(admin)).send({
      title, subjectId: maths, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: 20,
      questions: [{ prompt: 'Question 1', maxMarks: 5 }, { prompt: 'Question 2', maxMarks: 15 }],
    }).expect(201);
    const id = res.body.id as string;
    await http().put(`${T}/${id}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`${T}/${id}/publish`).set(bearer(admin)).expect(200);
    if (mode === 'QUESTION') await http().patch(`${QM(id)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    return id;
  };

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.TEACHERS_ENABLED = 'true';
    process.env.QUESTION_MARKING_ENABLED = 'true';
    ctx = await createTestApp();
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    hmId = await mk('dec.head', 'HEAD_COACH');
    xId = await mk('dec.x', 'MENTOR');
    await p().programmeMembership.createMany({ data: [{ userId: hmId, disciplineId: maths, source: 'MANUAL' }] });
    stJ = ctx.ids.studentJunior; stJ2 = ctx.ids.studentJunior2; stS = ctx.ids.studentSenior;
    admin = await login(ctx, 'admin');
    hm = await login(ctx, 'dec.head');
    cx = await login(ctx, 'dec.x');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2'); ss = await login(ctx, 'student.s');
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: xId, subjectId: maths }).expect(201);
  });
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.TEACHERS_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    await ctx?.app.close();
  });

  it('question by question: 2.25 and 7.75 are kept exactly, compose to 10; three decimals or above the maximum are refused; a correction rescales to two decimals', async () => {
    const id = await publishedTest('Decimal question marking', 'QUESTION');
    const [q1, q2] = (await p().testQuestion.findMany({ where: { testId: id }, orderBy: { order: 'asc' } })).map((q) => q.id);
    await http().put(`${QM(id)}/questions/${q1}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    await http().put(`${QM(id)}/questions/${q2}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    await submit(sj, id);
    await closeNow(id);
    await http().post(`${QM(id)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
    const code = (await paperOf(id, stJ)).publicCode;

    await http().post(`${MT}/${code}/q1/claim`).set(bearer(cx)).send({}).expect(200);
    // Refused with plain words: three decimals (the request check), above the question's maximum (the service).
    const three = await http().put(`${MT}/${code}/q1/marks`).set(bearer(cx)).send({ marks: 2.125 });
    expect(three.status).toBe(400);
    expect(JSON.stringify(three.body)).toMatch(/at most two decimals/);
    expect(await status(http().put(`${MT}/${code}/q1/marks`).set(bearer(cx)).send({ marks: 5.01 }))).toEqual([400, 'MARKS_INVALID']);
    // A draft of 2.5, then 2.25 submitted: the API answers numbers, never strings.
    const draft = (await http().put(`${MT}/${code}/q1/marks`).set(bearer(cx)).send({ marks: 2.5 }).expect(200)).body;
    expect(draft.myAssessment.marks).toBe(2.5);
    await http().post(`${MT}/${code}/q1/submit`).set(bearer(cx)).send({ marks: 2.25 }).expect(200);
    await http().post(`${MT}/${code}/q2/claim`).set(bearer(cx)).send({}).expect(200);
    await http().post(`${MT}/${code}/q2/submit`).set(bearer(cx)).send({ marks: 7.75 }).expect(200);
    const changes = await p().testMarkDraftChange.findMany({ where: { assessment: { taskId: await taskId(id, stJ, 1) } }, orderBy: { createdAt: 'asc' }, select: { oldMarks: true, newMarks: true } });
    expect(changes.map((c) => [c.oldMarks === null ? null : Number(c.oldMarks), Number(c.newMarks)])).toEqual([[null, 2.5], [2.5, 2.25]]);

    for (const n of [1, 2]) await http().post(`${QM(id)}/tasks/${await taskId(id, stJ, n)}/approve`).set(bearer(hm)).send({}).expect(200);
    const paper = await paperOf(id, stJ);
    expect(paper.status).toBe('APPROVED');
    expect(await total(paper.finalMarkingId!)).toBe(10);
    const detail = (await http().get(`${QM(id)}/tasks/${await taskId(id, stJ, 1)}`).set(bearer(hm)).expect(200)).body;
    expect(JSON.stringify(detail)).toContain('"marks":2.25');

    // Question 1: 5 → 3. 2.25 × 3 / 5 = 1.35 exactly; question 2 unchanged: 1.35 + 7.75 = 9.1.
    const qs = (await http().get(`${T}/${id}`).set(bearer(admin)).expect(200)).body.questions as Array<{ id: string; prompt: string }>;
    const preview = (await http().post(`${T}/${id}/corrections/preview`).set(bearer(admin)).send({ questions: [{ id: qs[0].id, prompt: qs[0].prompt, maxMarks: 3 }, { id: qs[1].id, prompt: qs[1].prompt, maxMarks: 15 }] }).expect(200)).body;
    expect(preview.rescale.sample).toEqual([expect.objectContaining({ before: 10, after: 9.1 })]);
    await http().post(`${T}/${id}/corrections`).set(bearer(admin)).send({ questions: [{ id: qs[0].id, prompt: qs[0].prompt, maxMarks: 3 }, { id: qs[1].id, prompt: qs[1].prompt, maxMarks: 15 }], reason: 'Question 1 is out of 3', confirm: true }).expect(200);
    const after = await paperOf(id, stJ);
    expect(await total(after.finalMarkingId!)).toBe(9.1);
    const d = await p().testQuestionDecision.findFirstOrThrow({ where: { taskId: await taskId(id, stJ, 1), supersededAt: null } });
    expect([d.source, Number(d.marks)]).toEqual(['ADJUSTED', 1.35]);
  });

  it('paper by paper: 4.25 + 12.5 = 16.75; results, ranking, report and CSV carry the decimals; the student sees 16.75', async () => {
    const id = await publishedTest('Decimal paper marking', 'PAPER');
    await submit(ss, id); await submit(sj2, id);
    await closeNow(id);
    await http().post(`${M(id)}/distribute`).set(bearer(hm)).send({ coachIds: [xId] }).expect(200);
    const q = (await p().testQuestion.findMany({ where: { testId: id }, orderBy: { order: 'asc' } })).map((x) => x.id);
    const mark = async (studentId: string, a: number, b: number) => {
      const sub = await paperOf(id, studentId);
      const marks = { scores: [{ questionId: q[0], marks: a }, { questionId: q[1], marks: b }] };
      const saved = (await http().put(`${MK}/submissions/${sub.publicCode}/marking`).set(bearer(cx)).send(marks).expect(200)).body;
      await http().post(`${MK}/submissions/${sub.publicCode}/marking/submit`).set(bearer(cx)).send(marks).expect(200);
      await http().post(`${M(id)}/submissions/${sub.id}/approve`).set(bearer(hm)).send({}).expect(200);
      return saved;
    };
    const sub = await paperOf(id, stS);
    expect(await status(http().put(`${MK}/submissions/${sub.publicCode}/marking`).set(bearer(cx)).send({ scores: [{ questionId: q[0], marks: 5.5 }] }))).toEqual([400, 'MARKS_EXCEED_MAXIMUM']);
    const saved = await mark(stS, 4.25, 12.5);
    expect(saved.myMarking.totalMarks).toBe(16.75);
    expect(Object.fromEntries(saved.myMarking.scores.map((s: any) => [s.questionId, s.marks]))).toEqual({ [q[0]]: 4.25, [q[1]]: 12.5 });
    await mark(stJ2, 4.25, 12.25);   // 16.5
    expect(await total((await paperOf(id, stS)).finalMarkingId!)).toBe(16.75);

    const rank = (await http().get(`${R(id)}/rankings`).set(bearer(hm)).expect(200)).body.data;
    expect(rank.map((r: any) => [r.rank, r.totalMarks])).toEqual([[1, 16.75], [2, 16.5]]);
    const report = (await http().get(`${R(id)}/report`).set(bearer(hm)).expect(200)).body;
    expect(report.summary).toMatchObject({ results: 2, average: 16.63, median: 16.63, min: 16.5, max: 16.75 });
    expect(report.questions[1]).toMatchObject({ average: 12.38, min: 12.25, max: 12.5 });
    const csv = (await http().get(`${R(id)}/export.csv`).set(bearer(hm)).expect(200)).text;
    expect(csv).toMatch(/4\.25,12\.5,16\.75,20/);

    await http().post(`${R(id)}/publish`).set(bearer(admin)).send({}).expect(200);
    const mine = (await http().get(`/api/v1/me/test-results/${id}`).set(bearer(ss)).expect(200)).body;
    expect(mine.result.totalMarks).toBe(16.75);
    expect(mine.result.questions.map((x: any) => x.marks)).toEqual([4.25, 12.5]);
  });
});
