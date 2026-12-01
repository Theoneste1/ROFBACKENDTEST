/**
 * Owner 2026-12-01 ("Drop marks, keep history"): a paper whose marking is IN PROGRESS (some questions marked) can be moved
 * to the right test by an Administrator or the Head Coach of its programme — the marks already given are dropped from the
 * paper (kept in the audit log: TEST_SUBMISSION_MARKS_DROPPED) and the paper starts fresh in the destination test. Only
 * with { discardMarks: true }. A FULLY marked paper never moves; a plain Coach moves a paper only before marking starts.
 *
 * Fixtures: a Mathematics test marked by question (coach X marks both questions; Head Coach HM heads Mathematics and marks
 * none of its questions); a published Physics test as the destination. Marks are auto-approved (production setting).
 */
import { randomUUID } from 'node:crypto';

import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('Move a paper after marking started — drop marks, keep history (owner 2026-12-01) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, cx: string, sj: string, sj2: string, ss: string;
  let maths: string, physics: string, xId: string, hmId: string, src: string, dest: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const T = '/api/v1/admin/tests';
  const ME = '/api/v1/me/tests';
  const MT = '/api/v1/marking/tasks';
  const QM = (id: string) => `${T}/${id}/question-marking`;
  const REASSIGN = (testId: string, subId: string) => `${T}/${testId}/submissions/${subId}/reassignment`;
  const reason = 'Physics answers sent to Mathematics';
  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) =>
    http().post(`${ME}/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'My answers' }).expect(201);
  const paperOf = (testId: string, studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
  const mark = async (code: string, ref: string, marks: number) => {
    await http().post(`${MT}/${code}/${ref}/claim`).set(bearer(cx)).expect(200);
    await http().post(`${MT}/${code}/${ref}/submit`).set(bearer(cx)).send({ marks }).expect(200);
  };
  const work = async (submissionId: string) => ({
    tasks: await p().testQuestionTask.count({ where: { submissionId } }),
    assessments: await p().testQuestionAssessment.count({ where: { task: { submissionId } } }),
    decisions: await p().testQuestionDecision.count({ where: { task: { submissionId } } }),
    markings: await p().testMarking.count({ where: { submissionId } }),
  });
  const publishedTest = async (title: string, subjectId: string) => {
    const res = await http().post(T).set(bearer(admin)).send({
      title, subjectId, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: 20,
      questions: [{ prompt: 'Question 1', maxMarks: 5 }, { prompt: 'Question 2', maxMarks: 15 }],
    }).expect(201);
    const id = res.body.id as string;
    await http().put(`${T}/${id}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`${T}/${id}/publish`).set(bearer(admin)).expect(200);
    return id;
  };

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.QUESTION_MARKING_ENABLED = 'true';
    process.env.MARKS_AUTO_APPROVE = 'true';
    ctx = await createTestApp();
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS_DROP', name: 'Physics', sortOrder: 1 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    hmId = await mk('mpd.head', 'HEAD_COACH');
    xId = await mk('mpd.x', 'MENTOR');
    await p().programmeMembership.create({ data: { userId: hmId, disciplineId: maths, source: 'MANUAL' } });
    admin = await login(ctx, 'admin');
    hm = await login(ctx, 'mpd.head'); cx = await login(ctx, 'mpd.x');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2'); ss = await login(ctx, 'student.s');
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: xId, subjectId: maths }).expect(201);

    src = await publishedTest('Mathematics (drop source)', maths);
    dest = await publishedTest('Physics (drop destination)', physics);
    await http().patch(`${QM(src)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    const qs = await p().testQuestion.findMany({ where: { testId: src }, orderBy: { order: 'asc' } });
    for (const q of qs) await http().put(`${QM(src)}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    await submit(sj, src); await submit(sj2, src); await submit(ss, src);
    await closeNow(src);
    await http().post(`${QM(src)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
  });
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    process.env.MARKS_AUTO_APPROVE = 'false';
    await ctx?.app.close();
  });

  it('Administrator: options warn (canDiscard, marksWillBeDropped); without discardMarks 409 and nothing changes; with it the paper moves, its marks are gone, the audit keeps the snapshot and the paper is NOT_STARTED in the destination', async () => {
    const a = await paperOf(src, ctx.ids.studentJunior);
    await mark(a.publicCode, 'q1', 3);
    const inProgress = await p().testSubmission.findUniqueOrThrow({ where: { id: a.id } });
    expect(inProgress.status).not.toBe('APPROVED');

    const o = (await http().get(REASSIGN(src, a.id)).set(bearer(admin)).expect(200)).body;
    expect(o).toMatchObject({ markingStarted: false, fullyMarked: false, canDiscard: true, marksWillBeDropped: 1 });
    expect(o.marksToDiscard).toEqual(expect.arrayContaining([expect.objectContaining({ question: 1, marks: 3, markedBy: 'mpd.x' })]));
    expect(o.destinations.find((d: { id: string }) => d.id === dest)).toMatchObject({ available: true, problem: null });

    const before = await work(a.id);
    const refused = await http().post(REASSIGN(src, a.id)).set(bearer(admin)).send({ testId: dest, level: a.level, reason });
    expect([refused.status, refused.body.code]).toEqual([409, 'MARKS_WOULD_BE_DISCARDED']);
    expect(refused.body.message).toMatch(/confirming that the marks already given will be dropped/);
    expect(await p().testSubmission.findUniqueOrThrow({ where: { id: a.id } })).toEqual(inProgress);
    expect(await work(a.id)).toEqual(before);

    const moved = (await http().post(REASSIGN(src, a.id)).set(bearer(admin)).send({ testId: dest, level: a.level, reason, discardMarks: true }).expect(200)).body;
    expect(moved).toMatchObject({ moved: true, after: { testId: dest } });
    const row = await p().testSubmission.findUniqueOrThrow({ where: { id: a.id } });
    expect([row.testId, row.status, row.finalMarkingId]).toEqual([dest, 'SUBMITTED', null]);
    expect(await work(a.id)).toEqual({ tasks: 0, assessments: 0, decisions: 0, markings: 0 });

    const dropped = await p().auditLog.findFirstOrThrow({ where: { action: 'TEST_SUBMISSION_MARKS_DROPPED', entityId: a.id } });
    expect(dropped.actorRole).toBe('ADMIN');
    const m = dropped.metadata as any;
    expect(m).toMatchObject({ publicCode: a.publicCode, reason, questionsWithMarks: 1, before: { testId: src }, after: { testId: dest } });
    expect(m.droppedAssessments).toEqual([expect.objectContaining({ question: 1, marks: 3, markedBy: 'mpd.x', status: 'APPROVED', versions: [expect.objectContaining({ version: 1, marks: 3 })] })]);
    expect(m.droppedDecisions).toEqual([expect.objectContaining({ question: 1, marks: 3, source: 'APPROVED_AS_MARKED', decidedBy: 'mpd.x' })]);
    expect(m.discardedMarks.length).toBeGreaterThan(0);
    const reassigned = await p().auditLog.findFirstOrThrow({ where: { action: 'TEST_SUBMISSION_REASSIGNED', entityId: a.id } });
    expect((reassigned.metadata as any).discardedMarks.length).toBe(m.discardedMarks.length);   // Archived marks still list them

    // The marks report of the destination: the paper is there, not started (marked from zero).
    const report = (await http().post('/api/v1/admin/marks-reports/report').set(bearer(admin)).send({ programmeId: physics, testIds: [dest] }).expect(200)).body;
    const r = report.rows.find((x: { submissionId: string }) => x.submissionId === a.id);
    expect(r).toMatchObject({ progress: 'NOT_STARTED', total: null });
  });

  it('a plain Coach cannot move a paper once marks are given (409 PAPER_MARKING_STARTED, even with discardMarks); the Head Coach of the programme can — options say so, discardMarks is required', async () => {
    const b = await paperOf(src, ctx.ids.studentJunior2);
    await mark(b.publicCode, 'q1', 4);
    const body = { testId: dest, level: b.level, reason };

    const oc = (await http().get(`${MT}/${b.publicCode}/q1/move`).set(bearer(cx)).expect(200)).body;
    expect(oc).toMatchObject({ markingStarted: true, fullyMarked: false, canDiscard: false, marksWillBeDropped: 1 });
    expect(oc.blocked).toMatch(/only the Head Coach or an Administrator can move it/);
    const coach = await http().post(`${MT}/${b.publicCode}/q1/move`).set(bearer(cx)).send({ ...body, discardMarks: true });
    expect([coach.status, coach.body.code]).toEqual([409, 'PAPER_MARKING_STARTED']);
    expect((await paperOf(src, ctx.ids.studentJunior2)).id).toBe(b.id);

    // The Head Coach marks none of its questions but heads Mathematics.
    const oh = (await http().get(`${MT}/${b.publicCode}/q1/move`).set(bearer(hm)).expect(200)).body;
    expect(oh).toMatchObject({ blocked: null, markingStarted: true, fullyMarked: false, canDiscard: true, marksWillBeDropped: 1 });
    const without = await http().post(`${MT}/${b.publicCode}/q1/move`).set(bearer(hm)).send(body);
    expect([without.status, without.body.code]).toEqual([409, 'MARKS_WOULD_BE_DISCARDED']);
    const ok = (await http().post(`${MT}/${b.publicCode}/q1/move`).set(bearer(hm)).send({ ...body, discardMarks: true }).expect(200)).body;
    expect(ok).toMatchObject({ moved: true, discardedMarks: 2 });   // the coach's assessment and its automatic approval
    expect((await p().testSubmission.findUniqueOrThrow({ where: { id: b.id } })).testId).toBe(dest);
    expect(await work(b.id)).toEqual({ tasks: 0, assessments: 0, decisions: 0, markings: 0 });
    const dropped = await p().auditLog.findFirstOrThrow({ where: { action: 'TEST_SUBMISSION_MARKS_DROPPED', entityId: b.id } });
    expect([dropped.actorId, dropped.actorRole]).toEqual([hmId, 'HEAD_COACH']);
  });

  it('a FULLY marked paper never moves (409 MARKING_STARTED, plain words) — Administrator and Head Coach alike; once a mark is returned it moves with discardMarks', async () => {
    const c = await paperOf(src, ctx.ids.studentSenior);
    await mark(c.publicCode, 'q1', 5);
    await mark(c.publicCode, 'q2', 12.5);
    const full = await p().testSubmission.findUniqueOrThrow({ where: { id: c.id } });
    expect(full.status).toBe('APPROVED');
    const body = { testId: dest, level: c.level, reason, discardMarks: true };

    const o = (await http().get(REASSIGN(src, c.id)).set(bearer(admin)).expect(200)).body;
    expect(o).toMatchObject({ markingStarted: true, fullyMarked: true, canDiscard: false, marksWillBeDropped: 0 });
    expect(o.markingStartedMessage).toMatch(/fully marked/);
    const admin409 = await http().post(REASSIGN(src, c.id)).set(bearer(admin)).send(body);
    expect([admin409.status, admin409.body.code]).toEqual([409, 'MARKING_STARTED']);
    expect(admin409.body.message).toMatch(/This paper is fully marked/);
    const bulk = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin)).send({ submissionIds: [c.id], ...body }).expect(200)).body;
    expect(bulk.skipped).toEqual([expect.objectContaining({ code: 'MARKING_STARTED' })]);
    const oh = (await http().get(`${MT}/${c.publicCode}/q1/move`).set(bearer(hm)).expect(200)).body;
    expect(oh).toMatchObject({ fullyMarked: true, canDiscard: false });
    expect(oh.blocked).toMatch(/fully marked/);
    const hm409 = await http().post(`${MT}/${c.publicCode}/q1/move`).set(bearer(hm)).send(body);
    expect([hm409.status, hm409.body.code]).toEqual([409, 'MARKING_STARTED']);
    // The level within the same test can still be corrected (marks kept).
    expect(await p().testSubmission.findUniqueOrThrow({ where: { id: c.id } })).toEqual(full);

    // The Head Coach returns question 2: marking is in progress again, so the paper can move with discardMarks.
    const q2 = await p().testQuestionTask.findFirstOrThrow({ where: { submissionId: c.id, round: 'FIRST', question: { order: 2 } } });
    await http().post(`${QM(src)}/tasks/${q2.id}/reopen`).set(bearer(hm)).send({ reason: 'Wrong subject, check first', to: 'RETURNED' }).expect(200);
    const o2 = (await http().get(REASSIGN(src, c.id)).set(bearer(admin)).expect(200)).body;
    expect(o2).toMatchObject({ markingStarted: false, fullyMarked: false, canDiscard: true, marksWillBeDropped: 2 });
    await http().post(REASSIGN(src, c.id)).set(bearer(admin)).send(body).expect(200);
    const row = await p().testSubmission.findUniqueOrThrow({ where: { id: c.id } });
    expect([row.testId, row.status, row.finalMarkingId]).toEqual([dest, 'SUBMITTED', null]);
    expect(await work(c.id)).toEqual({ tasks: 0, assessments: 0, decisions: 0, markings: 0 });
  });
});
