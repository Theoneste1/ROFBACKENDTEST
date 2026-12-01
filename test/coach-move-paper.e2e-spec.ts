/**
 * A marking coach moves a paper sent to the wrong test, before it is marked (owner 2026-11-29: "I am marking Physics and
 * find a paper that should have been submitted to Computing — I should be able to move it"). Question-level marking.
 *
 * Fixtures: a Mathematics test marked by question (coach X marks both questions; Head Coach HM heads Mathematics but marks
 * none of its questions); a published Physics test as the destination. Students J and J2 submit to Mathematics.
 */
import { randomUUID } from 'node:crypto';

import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('A marking coach moves a wrongly sent paper (owner 2026-11-29) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, cx: string, sj: string, sj2: string;
  let maths: string, physics: string, xId: string, hmId: string, stJ: string, stJ2: string, mathsTest: string, physicsTest: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const T = '/api/v1/admin/tests';
  const ME = '/api/v1/me/tests';
  const MT = '/api/v1/marking/tasks';
  const QM = (id: string) => `${T}/${id}/question-marking`;
  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) =>
    http().post(`${ME}/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'My answers' }).expect(201);
  const paperOf = (testId: string, studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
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
    ctx = await createTestApp();
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS_MOVE', name: 'Physics', sortOrder: 1 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    hmId = await mk('cmp.head', 'HEAD_COACH');
    xId = await mk('cmp.x', 'MENTOR');
    await p().programmeMembership.create({ data: { userId: hmId, disciplineId: maths, source: 'MANUAL' } });
    stJ = ctx.ids.studentJunior; stJ2 = ctx.ids.studentJunior2;
    admin = await login(ctx, 'admin');
    hm = await login(ctx, 'cmp.head'); cx = await login(ctx, 'cmp.x');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2');
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: xId, subjectId: maths }).expect(201);

    mathsTest = await publishedTest('Mathematics (move source)', maths);
    physicsTest = await publishedTest('Physics (move destination)', physics);
    await http().patch(`${QM(mathsTest)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    const qs = await p().testQuestion.findMany({ where: { testId: mathsTest }, orderBy: { order: 'asc' } });
    for (const q of qs) await http().put(`${QM(mathsTest)}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    await submit(sj, mathsTest); await submit(sj2, mathsTest);
    await closeNow(mathsTest);
    await http().post(`${QM(mathsTest)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
  });
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    await ctx?.app.close();
  });

  it('the coach who opened a question (no marks) moves the paper to the Physics test: tasks and their empty history removed, audited, blind', async () => {
    const sub = await paperOf(mathsTest, stJ);
    await http().post(`${MT}/${sub.publicCode}/q1/claim`).set(bearer(cx)).expect(200);

    const opts = (await http().get(`${MT}/${sub.publicCode}/q1/move`).set(bearer(cx)).expect(200)).body;
    expect(opts.blocked).toBeNull();
    expect(opts.destinations.map((d: { id: string }) => d.id)).toContain(physicsTest);
    expect(JSON.stringify(opts)).not.toMatch(/studentId|firstName|lastName|username/);
    // Owner 2026-11-29: the coach sees whose paper it is (name and school), never contact details or ids.
    const stu = await p().user.findUniqueOrThrow({ where: { id: stJ }, select: { firstName: true, lastName: true, school: { select: { name: true } } } });
    const shown = { candidateName: `${stu.firstName ?? ''} ${stu.lastName ?? ''}`.trim(), candidateSchool: stu.school?.name ?? null };
    expect(opts).toMatchObject(shown);

    const r = (await http().post(`${MT}/${sub.publicCode}/q1/move`).set(bearer(cx)).send({ testId: physicsTest, level: sub.level, reason: 'Sent to Mathematics by mistake' }).expect(200)).body;
    expect(r).toMatchObject({ ...shown, moved: true, code: sub.publicCode, removedQuestions: 2, to: { testTitle: 'Physics (move destination)', subjectName: 'Physics' } });
    expect(JSON.stringify(r)).not.toMatch(/studentId|firstName|lastName|username/);

    const after = await p().testSubmission.findUniqueOrThrow({ where: { id: sub.id } });
    expect([after.testId, after.status]).toEqual([physicsTest, 'SUBMITTED']);
    expect(await p().testQuestionTask.count({ where: { submissionId: sub.id } })).toBe(0);
    expect(await p().testTaskClaim.count({ where: { coachId: xId, task: { submissionId: sub.id } } })).toBe(0);
    const audit = await p().auditLog.findMany({ where: { entityId: sub.id, action: { in: ['TEST_SUBMISSION_MOVED_BY_MARKER', 'TEST_SUBMISSION_REASSIGNED'] } } });
    expect(audit.map((a) => a.action).sort()).toEqual(['TEST_SUBMISSION_MOVED_BY_MARKER', 'TEST_SUBMISSION_REASSIGNED']);
    expect(await p().testSubmissionCorrection.count({ where: { submissionId: sub.id, actorRole: 'MENTOR' } })).toBe(1);
  });

  it('owner 2026-12-01: once marks are typed a plain Coach can no longer move the paper (409 PAPER_MARKING_STARTED); the Head Coach of the programme (marking none of its questions) needs discardMarks (409 MARKS_WOULD_BE_DISCARDED); an Administrator uses their own reassignment (403 here); nothing changes', async () => {
    const sub = await paperOf(mathsTest, stJ2);
    await http().post(`${MT}/${sub.publicCode}/q1/claim`).set(bearer(cx)).expect(200);
    await http().put(`${MT}/${sub.publicCode}/q1/marks`).set(bearer(cx)).send({ marks: 2.5 }).expect(200);
    const body = { testId: physicsTest, level: sub.level, reason: 'Sent to Mathematics by mistake' };
    expect(await status(http().post(`${MT}/${sub.publicCode}/q1/move`).set(bearer(cx)).send(body))).toEqual([409, 'PAPER_MARKING_STARTED']);
    expect(await status(http().post(`${MT}/${sub.publicCode}/q1/move`).set(bearer(cx)).send({ ...body, discardMarks: true }))).toEqual([409, 'PAPER_MARKING_STARTED']);
    const o = (await http().get(`${MT}/${sub.publicCode}/q1/move`).set(bearer(cx)).expect(200)).body;
    expect(o.blocked).toMatch(/only the Head Coach or an Administrator can move it/);
    expect(o).toMatchObject({ markingStarted: true, canDiscard: false, marksWillBeDropped: 1 });
    expect(o.marksToDiscard).toEqual([expect.objectContaining({ question: 1, marks: 2.5, label: 'Question 1: 2.5 marks by cmp.x (typed, not submitted)' })]);
    expect(await status(http().post(`${MT}/${sub.publicCode}/q2/move`).set(bearer(hm)).send(body))).toEqual([409, 'MARKS_WOULD_BE_DISCARDED']);
    expect((await status(http().post(`${MT}/${sub.publicCode}/q1/move`).set(bearer(admin)).send(body)))[0]).toBe(403);
    expect((await paperOf(mathsTest, stJ2)).testId).toBe(mathsTest);
    expect(await p().testQuestionTask.count({ where: { submissionId: sub.id } })).toBe(2);
  });

  it('owner check 2026-11-29: another coach HOLDING a question (nothing typed) never blocks — the coach move and the Administrator move both end the hold at once; typed marks still refuse', async () => {
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const yId = (await p().user.create({ data: { username: 'cmp.y', firstName: 'Yvette', lastName: 'Test', email: 'cmp.y@test.local', role: 'MENTOR', passwordHash: hash, activatedAt: new Date() } })).id;
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: yId, subjectId: maths }).expect(201);
    const cy = await login(ctx, 'cmp.y');
    const ss = await login(ctx, 'student.s');
    const src = await publishedTest('Mathematics (held source)', maths);
    const dest = await publishedTest('Physics (held destination)', physics);
    await http().patch(`${QM(src)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    const qs = await p().testQuestion.findMany({ where: { testId: src }, orderBy: { order: 'asc' } });
    for (const q of qs) await http().put(`${QM(src)}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [xId, yId] }).expect(200);
    await submit(sj, src); await submit(sj2, src); await submit(ss, src);
    await closeNow(src);
    await http().post(`${QM(src)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);

    // 1. Coach Y holds q2 of J's paper (nothing typed); coach X opens q1 of the same paper and moves it to Physics.
    const a = await paperOf(src, stJ);
    await http().post(`${MT}/${a.publicCode}/q2/claim`).set(bearer(cy)).expect(200);
    await http().post(`${MT}/${a.publicCode}/q1/claim`).set(bearer(cx)).expect(200);
    const o = (await http().get(`${MT}/${a.publicCode}/q1/move`).set(bearer(cx)).expect(200)).body;
    expect(o.blocked).toBeNull();
    // The coach's window lists the destination as SELECTABLE (owner screenshot 2026-11-29: every test was greyed out).
    expect(o.destinations.find((d: { id: string }) => d.id === dest)).toMatchObject({ available: true });
    const t0 = Date.now();
    const mv = await http().post(`${MT}/${a.publicCode}/q1/move`).set(bearer(cx)).send({ testId: dest, level: 'JUNIOR', reason: 'Physics answers sent to Mathematics' });
    if (mv.status !== 200 && mv.status !== 201) throw new Error(`move ${mv.status} ${JSON.stringify(mv.body).slice(0, 300)}`);
    const moved = mv.body;
    expect(Date.now() - t0).toBeLessThan(5000);                                  // no waiting for Y's hold to expire
    expect(moved.moved).toBe(true);
    expect((await paperOf(dest, stJ)).id).toBe(a.id);                     // the paper is in the correct test
    expect(await p().testQuestionTask.count({ where: { submissionId: a.id } })).toBe(0);
    expect((await http().get(`${MT}/${a.publicCode}/q2`).set(bearer(cy))).status).not.toBe(200);   // Y's hold ended

    // 2. Administrator: coach Y holds q1 of J2's paper (nothing typed); the Administrator's Reassign moves it at once.
    const b = await paperOf(src, stJ2);
    await http().post(`${MT}/${b.publicCode}/q1/claim`).set(bearer(cy)).expect(200);
    const bulk = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin))
      .send({ submissionIds: [b.id], testId: dest, reason: 'Physics answers sent to Mathematics' }).expect(200)).body;
    expect([bulk.ready, bulk.skipped]).toEqual([1, []]);
    expect((await p().testSubmission.findUniqueOrThrow({ where: { id: b.id } })).testId).toBe(dest);
    expect(await p().testQuestionTask.count({ where: { submissionId: b.id } })).toBe(0);

    // 3. Y SUBMITTED marks on q2 of S's paper; coach X sees them listed but may no longer move it (owner 2026-12-01: a plain
    // Coach only before marking starts); the Head Coach confirms (discardMarks) and moves it; the marks are gone from the
    // tables and kept in the audit.
    const c = await p().testSubmission.findFirstOrThrow({ where: { testId: src, studentId: ctx.ids.studentSenior } });
    await http().post(`${MT}/${c.publicCode}/q2/claim`).set(bearer(cy)).expect(200);
    await http().post(`${MT}/${c.publicCode}/q2/submit`).set(bearer(cy)).send({ marks: 4.5 }).expect(200);
    await http().post(`${MT}/${c.publicCode}/q1/claim`).set(bearer(cx)).expect(200);
    const oc = (await http().get(`${MT}/${c.publicCode}/q1/move`).set(bearer(cx)).expect(200)).body;
    expect(oc.blocked).toMatch(/only the Head Coach or an Administrator/);
    expect(oc.destinations.find((d: { id: string }) => d.id === dest)).toMatchObject({ available: true });
    expect(oc.marksToDiscard).toEqual([expect.objectContaining({ question: 2, marks: 4.5, state: 'submitted', label: 'Question 2: 4.5 marks by cmp.y (submitted)' })]);
    const cBody = { testId: dest, level: 'SENIOR', reason: 'Physics answers sent to Mathematics' };
    expect(await status(http().post(`${MT}/${c.publicCode}/q1/move`).set(bearer(cx)).send({ ...cBody, discardMarks: true }))).toEqual([409, 'PAPER_MARKING_STARTED']);
    expect(await status(http().post(`${MT}/${c.publicCode}/q1/move`).set(bearer(hm)).send(cBody))).toEqual([409, 'MARKS_WOULD_BE_DISCARDED']);
    expect((await p().testSubmission.findUniqueOrThrow({ where: { id: c.id } })).testId).toBe(src);
    const assessmentIds = (await p().testQuestionAssessment.findMany({ where: { task: { submissionId: c.id } }, select: { id: true } })).map((x) => x.id);
    const cm = await http().post(`${MT}/${c.publicCode}/q1/move`).set(bearer(hm)).send({ ...cBody, discardMarks: true });
    expect([cm.status === 200 || cm.status === 201, cm.body.discardedMarks]).toEqual([true, 1]);
    expect((await p().testSubmission.findUniqueOrThrow({ where: { id: c.id } })).testId).toBe(dest);
    expect(await p().testQuestionTask.count({ where: { submissionId: c.id } })).toBe(0);
    expect(await p().testQuestionAssessment.count({ where: { id: { in: assessmentIds } } })).toBe(0);
    expect(await p().testAssessmentVersion.count({ where: { assessmentId: { in: assessmentIds } } })).toBe(0);
    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'TEST_SUBMISSION_MOVED_BY_MARKER', entityId: c.id } });
    expect((audit.metadata as { discardedMarks: Array<{ marks: number; markedBy: string }> }).discardedMarks)
      .toEqual([expect.objectContaining({ marks: 4.5, markedBy: 'cmp.y' })]);
  });

  it('owner 2026-12-01: a FULLY marked (APPROVED) paper never moves, even with discardMarks; once a question is reopened its decisions and COMPOSED result go with the move (discardMarks)', async () => {
    const src = await publishedTest('Mathematics (approved source)', maths);
    const dest = await publishedTest('Physics (approved destination)', physics);
    await http().patch(`${QM(src)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    const qs = await p().testQuestion.findMany({ where: { testId: src }, orderBy: { order: 'asc' } });
    for (const q of qs) await http().put(`${QM(src)}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    await submit(sj, src);
    await closeNow(src);
    await http().post(`${QM(src)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
    const a = await paperOf(src, stJ);
    for (const [ref, marks] of [['q1', 3], ['q2', 7.5]] as const) {
      await http().post(`${MT}/${a.publicCode}/${ref}/claim`).set(bearer(cx)).expect(200);
      await http().post(`${MT}/${a.publicCode}/${ref}/submit`).set(bearer(cx)).send({ marks }).expect(200);
    }
    for (const t of await p().testQuestionTask.findMany({ where: { submissionId: a.id, round: 'FIRST' } })) {
      await http().post(`${QM(src)}/tasks/${t.id}/approve`).set(bearer(hm)).send({}).expect(200);
    }
    const approved = await p().testSubmission.findUniqueOrThrow({ where: { id: a.id } });
    expect(approved.status).toBe('APPROVED');
    expect(approved.finalMarkingId).not.toBeNull();

    for (const discardMarks of [false, true]) {
      const refused = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin))
        .send({ submissionIds: [a.id], testId: dest, reason: 'Physics answers sent to Mathematics', discardMarks }).expect(200)).body;
      expect(refused.skipped).toEqual([expect.objectContaining({ code: 'MARKING_STARTED', message: expect.stringMatching(/fully marked/) })]);
    }
    expect(await status(http().post(`${MT}/${a.publicCode}/q1/move`).set(bearer(hm)).send({ testId: dest, level: a.level, reason: 'Physics answers sent to Mathematics', discardMarks: true }))).toEqual([409, 'MARKING_STARTED']);
    expect(await p().testSubmission.findUniqueOrThrow({ where: { id: a.id } })).toEqual(approved);

    // The Head Coach sends question 2 back for re-review: in progress again, so it moves with discardMarks.
    const q2 = await p().testQuestionTask.findFirstOrThrow({ where: { submissionId: a.id, round: 'FIRST', question: { order: 2 } } });
    await http().post(`${QM(src)}/tasks/${q2.id}/reopen`).set(bearer(hm)).send({ reason: 'Wrong subject, check first', to: 'SUBMITTED' }).expect(200);
    const dry = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin))
      .send({ submissionIds: [a.id], testId: dest, reason: 'Physics answers sent to Mathematics', dryRun: true }).expect(200)).body;
    expect(dry.ok[0].marksToDiscard.map((m: { label: string }) => m.label)).toEqual(expect.arrayContaining([
      'Question 1: 3 marks by cmp.x (approved)', 'Question 1: 3 marks approved by cmp.head',
    ]));
    const without = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin))
      .send({ submissionIds: [a.id], testId: dest, reason: 'Physics answers sent to Mathematics' }).expect(200)).body;
    expect(without.skipped).toEqual([expect.objectContaining({ code: 'MARKS_WOULD_BE_DISCARDED' })]);

    const done = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin))
      .send({ submissionIds: [a.id], testId: dest, reason: 'Physics answers sent to Mathematics', discardMarks: true }).expect(200)).body;
    expect(done.ready).toBe(1);
    const after = await p().testSubmission.findUniqueOrThrow({ where: { id: a.id } });
    expect([after.testId, after.status, after.finalMarkingId]).toEqual([dest, 'SUBMITTED', null]);
    expect(await p().testMarking.count({ where: { submissionId: a.id } })).toBe(0);
    expect(await p().testQuestionDecision.count({ where: { task: { submissionId: a.id } } })).toBe(0);
    expect(await p().testQuestionTask.count({ where: { submissionId: a.id } })).toBe(0);
    // Outside a move the database still refuses deleting marking history.
    const anyDecision = await p().testQuestionDecision.findFirst();
    if (anyDecision) await expect(p().testQuestionDecision.delete({ where: { id: anyDecision.id } })).rejects.toThrow(/never deleted/);
  });

  it('owner 2026-11-29 "Archived marks": every mark a move discarded is listed (paper, question, marks, coach, from/to, who moved it and why); Administrators and the Head Coach of the subject see it, a Coach is refused', async () => {
    const A = '/api/v1/admin/test-submissions/archived-marks';
    const all = (await http().get(A).query({ limit: 100 }).set(bearer(admin)).expect(200)).body;
    expect(all.meta.total).toBeGreaterThan(0);
    // Exactly the marks the moves' audit entries recorded (one entry per move: TEST_SUBMISSION_REASSIGNED).
    const audited = await p().$queryRaw<Array<{ n: bigint }>>`
      SELECT coalesce(sum(jsonb_array_length("metadata"->'discardedMarks')), 0)::bigint AS n FROM "AuditLog"
       WHERE "action" = 'TEST_SUBMISSION_REASSIGNED' AND jsonb_typeof("metadata"->'discardedMarks') = 'array'`;
    expect(all.meta.total).toBe(Number(audited[0].n));
    const row = all.data[0];
    expect(Object.keys(row).sort()).toEqual(['comment', 'fromSubject', 'fromTest', 'markedBy', 'marks', 'movedAt', 'movedBy', 'movedByRole', 'paperCode', 'question', 'reason', 'state', 'student', 'toSubject', 'toTest']);
    expect(typeof row.paperCode).toBe('string');
    expect(row.fromTest).not.toBe(row.toTest);
    // Search by paper code narrows the list to that paper.
    const one = (await http().get(A).query({ q: row.paperCode }).set(bearer(admin)).expect(200)).body;
    expect(one.data.every((x: { paperCode: string }) => x.paperCode === row.paperCode)).toBe(true);
    // The Head Coach of Mathematics (the moves came from Mathematics) sees them; a Coach has no access.
    expect((await http().get(A).set(bearer(hm)).expect(200)).body.meta.total).toBeGreaterThan(0);
    expect((await http().get(A).set(bearer(cx))).status).toBe(403);
  });
});
