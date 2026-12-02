/**
 * Google Workspace integration, stage 4 — question marks changed in a spreadsheet (owner decision 2, 2026-12-01), on
 * PostgreSQL with the Google fake and dummy data, through the real marking routes of BOTH marking modes:
 *   Mathematics paper marking (Q 10 / 10): student.j approved 7 + 5 = 12; student.j2 marked, not approved.
 *   Mathematics question marking (Q 10 / 5): student.j both questions approved by the Head Coach (6, 4 = 10).
 * A spreadsheet edit never changes a mark: it becomes a PENDING MarkChangeRequest that a Head Coach of the subject or an
 * Administrator approves or rejects; validation, scope, stale requests and the official totals are checked.
 */
import { randomUUID } from 'node:crypto';

import { GoogleClient } from '../src/google-workspace/google-client.js';
import { SheetWriterService } from '../src/google-workspace/sheet-writer.service.js';
import { FakeGoogle } from '../src/google-workspace/testing/fake-google.js';
import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const GW = '/api/v1/admin/google-workspace';
const MC = '/api/v1/admin/marks-reports/mark-changes';

describe('Google Workspace — mark changes from a spreadsheet (e2e, mocked Google)', () => {
  let ctx: TestContext;
  let fake: FakeGoogle;
  let sa: string, admin: string, hm: string, hp: string, cx: string, sj: string, sj2: string;
  let maths: string, physics: string, coachId: string;
  let pTest: string, qTest: string, pSheet: string, qSheet: string, pSid: string, qSid: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const T = '/api/v1/admin/tests';
  const header = (sid: string) => fake.grid(sid)[0] as string[];
  const rowOf = (sid: string, testId: string, studentId: string) =>
    p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } }).then((s) => ({ row: fake.rowOf(sid, s.id), sub: s }));
  const cell = async (sid: string, testId: string, studentId: string, h: string) => fake.grid(sid)[(await rowOf(sid, testId, studentId)).row][header(sid).indexOf(h)];
  const edit = async (sid: string, testId: string, studentId: string, h: string, v: string | number) => fake.userEdit(sid, (await rowOf(sid, testId, studentId)).row, header(sid).indexOf(h), v);
  const syncNow = async (sheetId: string) => (await http().post(`${GW}/sheets/${sheetId}/sync`).set(bearer(sa)).expect(200)).body;
  const finalTotal = async (testId: string, studentId: string) => {
    const s = await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } }, select: { finalMarking: { select: { totalMarks: true } } } });
    return Number(s.finalMarking!.totalMarks);
  };
  const requests = (where: object = {}) => p().markChangeRequest.findMany({ where: { source: 'GOOGLE_SHEET', ...where }, orderBy: { createdAt: 'asc' } });

  const newTest = async (title: string, questions: number[]) => {
    const res = await http().post(T).set(bearer(admin)).send({
      title, subjectId: maths, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: questions.reduce((a, b) => a + b, 0),
      questions: questions.map((m, i) => ({ prompt: `Question ${i + 1}`, maxMarks: m })),
    }).expect(201);
    await http().put(`${T}/${res.body.id}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`${T}/${res.body.id}/publish`).set(bearer(admin)).expect(200);
    return res.body.id as string;
  };
  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) => http().post(`/api/v1/me/tests/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'answers' }).expect(201);
  const makeSheet = async (testId: string, round: string) => {
    const id = (await http().post(`${GW}/sheets`).set(bearer(sa)).send({ testId, year: 2026, roundLabel: round }).expect(202)).body.id as string;
    await ctx.app.get(SheetWriterService).idle();
    return { id, sid: (await p().googleSheet.findUniqueOrThrow({ where: { id } })).spreadsheetId! };
  };

  beforeAll(async () => {
    process.env.GOOGLE_WORKSPACE_ENABLED = 'true';
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.QUESTION_MARKING_ENABLED = 'true';
    ctx = await createTestApp();
    fake = new FakeGoogle();
    fake.addSharedDrive('drive-test', 'ROF Test Drive');
    ctx.app.get(GoogleClient).useForTests(fake);
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS_GM', name: 'Physics', sortOrder: 2 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'SUPER_ADMIN' | 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    await mk('gm.sa', 'SUPER_ADMIN');
    const hmId = await mk('gm.head', 'HEAD_COACH');
    const hpId = await mk('gm.phys', 'HEAD_COACH');
    coachId = await mk('gm.coach', 'MENTOR');
    await p().programmeMembership.create({ data: { userId: hmId, disciplineId: maths, source: 'MANUAL' } });
    await p().programmeMembership.create({ data: { userId: hpId, disciplineId: physics, source: 'MANUAL' } });
    sa = await login(ctx, 'gm.sa'); admin = await login(ctx, 'admin'); hm = await login(ctx, 'gm.head'); hp = await login(ctx, 'gm.phys'); cx = await login(ctx, 'gm.coach');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2');
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId, subjectId: maths }).expect(201);

    // Paper marking: j approved 7 + 5; j2 marked 3 + 3, not approved.
    pTest = await newTest('Maths Round 4 (paper)', [10, 10]);
    await submit(sj, pTest); await submit(sj2, pTest);
    await closeNow(pTest);
    await http().post(`${T}/${pTest}/marking/distribute`).set(bearer(admin)).send({ coachIds: [coachId] }).expect(200);
    const pq = (await p().testQuestion.findMany({ where: { testId: pTest }, orderBy: { order: 'asc' } })).map((q) => q.id);
    for (const [st, marks] of [[ctx.ids.studentJunior, [7, 5]], [ctx.ids.studentJunior2, [3, 3]]] as const) {
      const s = await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId: pTest, studentId: st } } });
      await http().post(`/api/v1/marking/submissions/${s.publicCode}/marking/submit`).set(bearer(cx)).send({ scores: pq.map((questionId, i) => ({ questionId, marks: marks[i] })) }).expect(200);
    }
    const subJ = await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId: pTest, studentId: ctx.ids.studentJunior } } });
    await http().post(`${T}/${pTest}/marking/submissions/${subJ.id}/approve`).set(bearer(admin)).send({}).expect(200);

    // Question marking: j approved 6 and 4 by the Head Coach.
    qTest = await newTest('Maths Round 5 (questions)', [10, 5]);
    const QM = `${T}/${qTest}/question-marking`;
    await http().patch(`${QM}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    for (const q of await p().testQuestion.findMany({ where: { testId: qTest } })) await http().put(`${QM}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [coachId] }).expect(200);
    await submit(sj, qTest);
    await closeNow(qTest);
    await http().post(`${QM}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
    const code = (await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId: qTest, studentId: ctx.ids.studentJunior } } })).publicCode;
    for (const [order, marks] of [[1, 6], [2, 4]] as const) {
      await http().post(`/api/v1/marking/tasks/${code}/q${order}/claim`).set(bearer(cx)).send({}).expect(200);
      await http().post(`/api/v1/marking/tasks/${code}/q${order}/submit`).set(bearer(cx)).send({ marks }).expect(200);
      const task = await p().testQuestionTask.findFirstOrThrow({ where: { submission: { testId: qTest, studentId: ctx.ids.studentJunior }, question: { order }, round: 'FIRST' } });
      await http().post(`${QM}/tasks/${task.id}/approve`).set(bearer(hm)).send({}).expect(200);
    }

    await http().put(`${GW}/connection`).set(bearer(sa)).send({ sharedDriveId: 'drive-test' }).expect(200);
    ({ id: pSheet, sid: pSid } = await makeSheet(pTest, 'Round 4'));
    ({ id: qSheet, sid: qSid } = await makeSheet(qTest, 'Round 5'));
  }, 240_000);

  afterAll(async () => {
    for (const k of ['GOOGLE_WORKSPACE_ENABLED', 'HEAD_COACHES_ENABLED', 'QUESTION_MARKING_ENABLED']) delete process.env[k];
    ctx?.app.get(GoogleClient).useForTests(null);
    await ctx?.app.close();
  });

  it('the sheet shows the approved marks and the official total', async () => {
    expect([await cell(pSid, pTest, ctx.ids.studentJunior, 'Q1 (max 10)'), await cell(pSid, pTest, ctx.ids.studentJunior, 'Total marks')]).toEqual([7, 12]);
    expect(await cell(pSid, pTest, ctx.ids.studentJunior2, 'Q1 (max 10)')).toBe('—');
    expect(await cell(qSid, qTest, ctx.ids.studentJunior, 'Total marks')).toBe(10);
  });

  it('an approved mark changed in the sheet becomes a PENDING request; the approved mark and the total stay; the cell returns to the approved mark', async () => {
    const J = ctx.ids.studentJunior;
    await edit(pSid, pTest, J, 'Q1 (max 10)', 8.5);
    const r = await syncNow(pSheet);
    expect(r).toMatchObject({ proposed: 1, applied: 0 });
    const [req] = await requests();
    expect(req).toMatchObject({ status: 'PENDING', oldMarks: 7, newMarks: 8.5, requestedById: null, requestedByLabel: 'Google Sheets editor (identity not verified)', sheetId: pSheet });
    expect(await finalTotal(pTest, J)).toBe(12);
    expect(await cell(pSid, pTest, J, 'Q1 (max 10)')).toBe(7);
    expect(String(await cell(pSid, pTest, J, 'Sync status'))).toContain('from 7 to 8.5 sent for approval');
    const change = await p().googleSyncChange.findFirstOrThrow({ where: { sheetId: pSheet, columnKey: 'q1' } });
    expect([change.outcome, change.linkedId]).toEqual(['PROPOSED', req.id]);
    expect(await p().auditLog.count({ where: { action: 'MARK_CHANGE_REQUESTED', entityId: req.id } })).toBe(1);
  });

  it('the same value again adds nothing; a different value replaces the pending request', async () => {
    const J = ctx.ids.studentJunior;
    await edit(pSid, pTest, J, 'Q1 (max 10)', 8.5);
    expect(await syncNow(pSheet)).toMatchObject({ changesSeen: 0 });
    expect(await requests({ status: 'PENDING' })).toHaveLength(1);
    await edit(pSid, pTest, J, 'Q1 (max 10)', 9);
    expect(await syncNow(pSheet)).toMatchObject({ proposed: 1 });
    const all = await requests();
    expect(all.map((x) => [x.status, Number(x.newMarks)])).toEqual([['WITHDRAWN', 8.5], ['PENDING', 9]]);
  });

  it('refused: above the maximum, not a number, three decimals, a question still in marking; the sheet\'s total is never read', async () => {
    const J = ctx.ids.studentJunior, J2 = ctx.ids.studentJunior2;
    await edit(pSid, pTest, J, 'Q2 (max 10)', 11);
    await edit(pSid, pTest, J2, 'Q1 (max 10)', 6);
    await edit(pSid, pTest, J2, 'Q2 (max 10)', 'six');
    await edit(pSid, pTest, J, 'Total marks', 20);
    const r = await syncNow(pSheet);
    expect(r).toMatchObject({ proposed: 0, rejected: 4 });
    const msgs = (await p().googleSyncChange.findMany({ where: { sheetId: pSheet, outcome: { in: ['REJECTED', 'REVERTED'] } } })).map((c) => c.message);
    expect(msgs.some((m) => m?.includes('from 0 to 10'))).toBe(true);
    expect(msgs.some((m) => m?.includes('no approved mark yet'))).toBe(true);
    expect(await cell(pSid, pTest, J, 'Total marks')).toBe(12);
    expect(await requests({ status: 'PENDING' })).toHaveLength(1);
    await edit(pSid, pTest, J, 'Q2 (max 10)', 5.555);
    expect(await syncNow(pSheet)).toMatchObject({ rejected: 1 });
  });

  it('who decides: the Head Coach of the subject or an Administrator; never a Coach, a Student or another subject\'s Head Coach', async () => {
    const [req] = await requests({ status: 'PENDING' });
    expect(await status(http().post(`${MC}/${req.id}/approve`).set(bearer(hp)).send({}))).toEqual([403, 'SCOPE_FORBIDDEN']);
    expect((await http().post(`${MC}/${req.id}/approve`).set(bearer(cx)).send({})).status).toBe(403);
    expect((await http().post(`${MC}/${req.id}/approve`).set(bearer(sj)).send({})).status).toBe(403);
    const list = (await http().get(`${MC}?status=PENDING`).set(bearer(hm)).expect(200)).body;
    expect(list[0]).toMatchObject({ id: req.id, source: 'GOOGLE_SHEET', requestedBy: 'Google Sheets editor (identity not verified)', oldMarks: 7, newMarks: 9, question: 1 });
  });

  it('approval applies the change exactly like a correction: history kept, the official total recomputed (exact hundredths), the sheet updated', async () => {
    const J = ctx.ids.studentJunior;
    const [req] = await requests({ status: 'PENDING' });
    const changesBefore = await p().testMarkChange.count({ where: { marking: { submission: { testId: pTest, studentId: J } } } });
    const done = (await http().post(`${MC}/${req.id}/approve`).set(bearer(hm)).send({ note: 'Checked the paper' }).expect(200)).body;
    expect(done).toMatchObject({ status: 'APPROVED', decisionNote: 'Checked the paper' });
    expect(await finalTotal(pTest, J)).toBe(14);
    const markings = await p().testMarking.findMany({ where: { submission: { testId: pTest, studentId: J } }, orderBy: { createdAt: 'asc' }, select: { kind: true } });
    expect(markings.map((m) => m.kind)).toEqual(['FIRST', 'ADJUSTMENT']);       // the original marking is kept
    expect(await p().testMarkChange.count({ where: { marking: { submission: { testId: pTest, studentId: J } } } })).toBe(changesBefore + 1);   // the change is logged
    expect(await p().auditLog.count({ where: { action: 'MARK_CHANGE_APPROVED', entityId: req.id } })).toBe(1);
    expect((await p().googleSheet.findUniqueOrThrow({ where: { id: pSheet } })).dirtyAt).not.toBeNull();
    await syncNow(pSheet);
    expect([await cell(pSid, pTest, J, 'Q1 (max 10)'), await cell(pSid, pTest, J, 'Total marks')]).toEqual([9, 14]);
    expect(await status(http().post(`${MC}/${req.id}/reject`).set(bearer(hm)).send({ note: 'Too late' }))).toEqual([409, 'MARK_CHANGE_NOT_PENDING']);
  });

  it('rejection needs a reason and keeps the approved mark', async () => {
    const J = ctx.ids.studentJunior;
    await edit(pSid, pTest, J, 'Q2 (max 10)', 2);
    await syncNow(pSheet);
    const [req] = await requests({ status: 'PENDING' });
    expect(await status(http().post(`${MC}/${req.id}/reject`).set(bearer(admin)).send({}))).toEqual([400, 'VALIDATION_FAILED']);
    await http().post(`${MC}/${req.id}/reject`).set(bearer(admin)).send({ note: 'The marker was right' }).expect(200);
    expect((await p().markChangeRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('REJECTED');
    expect(await finalTotal(pTest, J)).toBe(14);
  });

  it('a request based on an old mark is not approved (409): the mark changed in the meantime', async () => {
    const J = ctx.ids.studentJunior;
    await edit(pSid, pTest, J, 'Q2 (max 10)', 6);
    await syncNow(pSheet);
    const [first] = await requests({ status: 'PENDING' });
    // Meanwhile a correction through the LMS changes the same approved mark (here: another request approved first).
    await p().markChangeRequest.update({ where: { id: first.id }, data: { status: 'APPROVED' } });   // set aside
    await edit(pSid, pTest, J, 'Q2 (max 10)', 7);
    await syncNow(pSheet);
    const [second] = await requests({ status: 'PENDING' });
    await p().markChangeRequest.update({ where: { id: first.id }, data: { status: 'PENDING' } });
    await http().post(`${MC}/${second.id}/approve`).set(bearer(hm)).send({}).expect(200);              // Q2: 5 → 7
    expect(await status(http().post(`${MC}/${first.id}/approve`).set(bearer(hm)).send({}))).toEqual([409, 'MARK_CHANGED_SINCE_REQUEST']);
    expect(await finalTotal(pTest, J)).toBe(16);
  });

  it('question-level marking: the approved decision is superseded by an adjusted one and the final marking is recomposed', async () => {
    const J = ctx.ids.studentJunior;
    await edit(qSid, qTest, J, 'Q2 (max 5)', 4.25);
    expect(await syncNow(qSheet)).toMatchObject({ proposed: 1 });
    const [req] = await requests({ status: 'PENDING', sheetId: qSheet });
    expect(Number(req.oldMarks)).toBe(4);
    await http().post(`${MC}/${req.id}/approve`).set(bearer(admin)).send({}).expect(200);
    expect(await finalTotal(qTest, J)).toBe(10.25);
    const task = await p().testQuestionTask.findFirstOrThrow({ where: { submission: { testId: qTest, studentId: J }, question: { order: 2 }, round: 'FIRST' }, include: { decisions: { orderBy: { decidedAt: 'asc' } } } });
    expect(task.decisions.map((d) => [d.source, Number(d.marks), d.supersededAt !== null])).toEqual([['APPROVED_AS_MARKED', 4, true], ['ADJUSTED', 4.25, false]]);
    await syncNow(qSheet);
    expect([await cell(qSid, qTest, J, 'Q2 (max 5)'), await cell(qSid, qTest, J, 'Total marks')]).toEqual([4.25, 10.25]);
  });
});
