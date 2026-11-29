/**
 * Head Coach marking (owner 2026-11-29): Head Coaches mark the subjects they head by default — question by question and
 * paper by paper — exactly as coaches (blind, only what they are given or claim), and never decide on their own marking:
 * approving, returning or choosing it is refused with 403 OWN_MARKING; "Approve selected" skips it with that reason;
 * another Head Coach of the subject or an Administrator does it. A Head Coach of another subject cannot mark; an
 * Administrator (never a peer) can take a Head Coach's marking away per subject, and then they cannot mark it.
 *
 * Fixtures: Mathematics, headed by HM and HM2; Physics, headed by HP. Coach X marks Mathematics.
 */
import { randomUUID } from 'node:crypto';

import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('Head Coach marking (owner 2026-11-29) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, hm2: string, hp: string, cx: string, sj: string, sj2: string, ss: string;
  let maths: string, hmId: string, hm2Id: string, hpId: string, xId: string, stJ: string, stJ2: string, stS: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const T = '/api/v1/admin/tests';
  const ME = '/api/v1/me/tests';
  const MT = '/api/v1/marking/tasks';
  const MK = '/api/v1/marking';
  const QM = (id: string) => `${T}/${id}/question-marking`;
  const M = (id: string) => `${T}/${id}/marking`;
  const PA = (id: string) => `/api/v1/admin/coaches/${id}/programme-access`;

  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) =>
    http().post(`${ME}/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'My answers' }).expect(201);
  const paperOf = (testId: string, studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
  const taskId = async (testId: string, studentId: string, order: number) =>
    (await p().testQuestionTask.findFirstOrThrow({ where: { submission: { testId, studentId }, question: { order }, round: 'FIRST', cycle: 0 } })).id;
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
    const physics = (await p().discipline.create({ data: { code: 'PHYSICS', name: 'Physics', sortOrder: 1 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    hmId = await mk('hcm.head', 'HEAD_COACH');
    hm2Id = await mk('hcm.head2', 'HEAD_COACH');
    hpId = await mk('hcm.phys', 'HEAD_COACH');
    xId = await mk('hcm.x', 'MENTOR');
    await p().programmeMembership.createMany({ data: [
      { userId: hmId, disciplineId: maths, source: 'MANUAL' }, { userId: hm2Id, disciplineId: maths, source: 'MANUAL' },
      { userId: hpId, disciplineId: physics, source: 'MANUAL' },
    ] });
    stJ = ctx.ids.studentJunior; stJ2 = ctx.ids.studentJunior2; stS = ctx.ids.studentSenior;
    admin = await login(ctx, 'admin');
    hm = await login(ctx, 'hcm.head'); hm2 = await login(ctx, 'hcm.head2'); hp = await login(ctx, 'hcm.phys');
    cx = await login(ctx, 'hcm.x');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2'); ss = await login(ctx, 'student.s');
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: xId, subjectId: maths }).expect(201);
  });
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.TEACHERS_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    await ctx?.app.close();
  });

  it('a Head Coach holds tests.mark and is a marker candidate of the subjects they head (not of another subject)', async () => {
    expect((await http().get('/api/v1/me/permissions').set(bearer(hm))).body.permissions).toContain('tests.mark');
    expect((await http().get('/api/v1/me/permissions').set(bearer(admin))).body.permissions).not.toContain('tests.mark');
    const cands = (await http().get('/api/v1/admin/test-markers/candidates').query({ subjectId: maths }).set(bearer(admin)).expect(200)).body.data;
    const hmRow = cands.find((c: any) => c.id === hmId);
    expect(hmRow).toMatchObject({ role: 'HEAD_COACH', programmeMember: true, mayMark: true });
    expect(cands.find((c: any) => c.id === hpId)).toMatchObject({ role: 'HEAD_COACH', programmeMember: false, mayMark: false });
  });

  it('question by question: the Head Coach claims and marks; never approves or returns their own; Approve selected skips it; another Head Coach approves it', async () => {
    const id = await publishedTest('HC question marking', 'QUESTION');
    const [q1, q2] = (await p().testQuestion.findMany({ where: { testId: id }, orderBy: { order: 'asc' } })).map((q) => q.id);
    // A Head Coach of another subject is not a possible marker; the subject's Head Coach is (the database agrees).
    expect(await status(http().put(`${QM(id)}/questions/${q1}/markers`).set(bearer(admin)).send({ add: [hpId] }))).toEqual([400, 'COACH_NOT_AUTHORIZED']);
    await http().put(`${QM(id)}/questions/${q1}/markers`).set(bearer(hm2)).send({ add: [hmId, xId] }).expect(200);
    await http().put(`${QM(id)}/questions/${q2}/markers`).set(bearer(hm2)).send({ add: [xId] }).expect(200);
    await submit(sj, id); await submit(sj2, id); await submit(ss, id);
    await closeNow(id);
    await http().post(`${QM(id)}/tasks/generate`).set(bearer(hm2)).send({}).expect(200);
    const [a, b] = [(await paperOf(id, stJ)).publicCode, (await paperOf(id, stJ2)).publicCode];

    // The Head Coach's own pool: Q1 only (blind, like any coach); Q2 is not theirs.
    expect((await http().get(MT).set(bearer(hm)).expect(200)).body.data.length).toBeGreaterThan(0);
    await http().post(`${MT}/${a}/q1/claim`).set(bearer(hm)).send({}).expect(200);
    await http().post(`${MT}/${a}/q1/submit`).set(bearer(hm)).send({ marks: 4 }).expect(200);
    expect(await status(http().post(`${MT}/${a}/q2/claim`).set(bearer(hm)).send({}))).not.toEqual([200, null]);
    expect(await status(http().post(`${MT}/${b}/q1/claim`).set(bearer(hp)).send({}))).not.toEqual([200, null]);
    await http().post(`${MT}/${b}/q1/claim`).set(bearer(cx)).send({}).expect(200);
    await http().post(`${MT}/${b}/q1/submit`).set(bearer(cx)).send({ marks: 3 }).expect(200);

    const own = await taskId(id, stJ, 1);
    const other = await taskId(id, stJ2, 1);
    expect(await status(http().post(`${QM(id)}/tasks/${own}/approve`).set(bearer(hm)).send({}))).toEqual([403, 'OWN_MARKING']);
    expect(await status(http().post(`${QM(id)}/tasks/${own}/return`).set(bearer(hm)).send({ reason: 'Recheck please.' }))).toEqual([403, 'OWN_MARKING']);
    const many = (await http().post(`${QM(id)}/tasks/approve-many`).set(bearer(hm)).send({ taskIds: [own, other] }).expect(200)).body;
    expect(many).toMatchObject({ approved: 1, approvedTaskIds: [other], skipped: [{ taskId: own, code: 'OWN_MARKING' }] });
    expect((await p().testQuestionTask.findUniqueOrThrow({ where: { id: own } })).status).toBe('SUBMITTED');
    // Another Head Coach of the subject approves it.
    await http().post(`${QM(id)}/tasks/${own}/approve`).set(bearer(hm2)).send({}).expect(200);
    expect((await p().testQuestionTask.findUniqueOrThrow({ where: { id: own } })).status).toBe('APPROVED');
  });

  it('paper by paper: the Head Coach is given papers and marks them; never approves, returns or chooses their own; an Administrator approves', async () => {
    const id = await publishedTest('HC paper marking', 'PAPER');
    await submit(ss, id);
    await closeNow(id);
    await http().post(`${M(id)}/distribute`).set(bearer(hm2)).send({ coachIds: [hmId] }).expect(200);
    const sub = await paperOf(id, stS);
    const q = (await p().testQuestion.findMany({ where: { testId: id }, orderBy: { order: 'asc' } })).map((x) => x.id);
    const marks = { scores: [{ questionId: q[0], marks: 4, comment: null }, { questionId: q[1], marks: 12 }] };
    await http().put(`${MK}/submissions/${sub.publicCode}/marking`).set(bearer(hm)).send(marks).expect(200);
    await http().post(`${MK}/submissions/${sub.publicCode}/marking/submit`).set(bearer(hm)).send(marks).expect(200);
    expect(await status(http().post(`${M(id)}/submissions/${sub.id}/approve`).set(bearer(hm)).send({}))).toEqual([403, 'OWN_MARKING']);
    expect(await status(http().post(`${M(id)}/submissions/${sub.id}/return`).set(bearer(hm)).send({ comment: 'Recheck please.' }))).toEqual([403, 'OWN_MARKING']);
    expect(await status(http().post(`${M(id)}/submissions/${sub.id}/choose`).set(bearer(hm)).send({ source: 'FIRST', reason: 'My own marking' }))).toEqual([403, 'OWN_MARKING']);
    await http().post(`${M(id)}/submissions/${sub.id}/approve`).set(bearer(admin)).send({}).expect(200);
    expect((await paperOf(id, stS)).status).toBe('APPROVED');
  });

  it('an Administrator (never a peer Head Coach) takes marking away from a Head Coach per subject; then they cannot be given questions', async () => {
    const id = await publishedTest('HC restricted', 'QUESTION');
    const [q1] = (await p().testQuestion.findMany({ where: { testId: id }, orderBy: { order: 'asc' } })).map((x) => x.id);
    expect((await http().get(PA(hmId)).set(bearer(hm2))).status).toBe(404);
    expect(await status(http().put(PA(hmId)).set(bearer(admin)).send({ programmeId: maths, capability: 'STUDENTS', allowed: false, reason: 'Not for Head Coaches' })))
      .toEqual([400, 'CAPABILITY_NOT_FOR_ROLE']);
    const view = (await http().put(PA(hmId)).set(bearer(admin)).send({ programmeId: maths, capability: 'MARKING', allowed: false, reason: 'Conflict of interest' }).expect(200)).body;
    expect(view.capabilities.map((c: any) => c.key)).toEqual(['MARKING']);
    expect(await status(http().put(`${QM(id)}/questions/${q1}/markers`).set(bearer(hm2)).send({ add: [hmId] }))).toEqual([400, 'COACH_NOT_AUTHORIZED']);
    await http().put(PA(hmId)).set(bearer(admin)).send({ programmeId: maths, capability: 'MARKING', allowed: true }).expect(200);
    await http().put(`${QM(id)}/questions/${q1}/markers`).set(bearer(hm2)).send({ add: [hmId] }).expect(200);
  });

  it('a Head Coach who stops heading the subject loses their open question work there at once', async () => {
    const id = await publishedTest('HC heads change', 'QUESTION');
    const [q1] = (await p().testQuestion.findMany({ where: { testId: id }, orderBy: { order: 'asc' } })).map((x) => x.id);
    await http().put(`${QM(id)}/questions/${q1}/markers`).set(bearer(hm)).send({ add: [hm2Id] }).expect(200);
    await submit(sj, id);
    await closeNow(id);
    await http().post(`${QM(id)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
    const code = (await paperOf(id, stJ)).publicCode;
    await http().post(`${MT}/${code}/q1/claim`).set(bearer(hm2)).send({}).expect(200);
    const t1 = await taskId(id, stJ, 1);
    await http().put(`/api/v1/admin/programmes/${maths}/heads`).set(bearer(admin)).send({ userIds: [hmId] }).expect(200);
    expect(await p().testQuestionTask.findUniqueOrThrow({ where: { id: t1 }, select: { status: true, holderId: true } })).toEqual({ status: 'NOT_STARTED', holderId: null });
    expect((await p().testTaskClaim.findFirstOrThrow({ where: { taskId: t1, coachId: hm2Id } })).endReason).toBe('AUTHORISATION_LOST');
    await http().put(`/api/v1/admin/programmes/${maths}/heads`).set(bearer(admin)).send({ userIds: [hmId, hm2Id] }).expect(200);
  });
});
