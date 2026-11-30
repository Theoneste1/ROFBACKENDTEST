/**
 * Programme marks report (owner 2026-11-29) on PostgreSQL, through the real marking routes of BOTH modes:
 *   Mathematics (question marking, questions 10 / 5 / 10):
 *     student.j  — every question approved: 4, a genuine 0, 10 → total 14 = the COMPOSED final marking's total;
 *     student.j2 — Q1 submitted (awaiting the Head Coach), Q2 returned for correction, Q3 not started → total "—";
 *     student.s  — nothing marked yet → still listed, every question "—".
 *   Physics (paper marking, questions 10 / 15): one paper — before approval "—", after approval 16 = the final marking.
 *   Computing: a programme of its own (isolation).
 * Plus: question analysis from approved marks only, summaries, the marking details (proposed vs final), column choice
 * and order, saved layouts (save, change, reuse on another test, author-only edit, never listed as custom reports),
 * incompatible tests, paging, Excel (4 sheets) and PDF (whole test and one student), and access (Administrator, Head
 * Coach of the programme only; Coach and Teacher refused).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

import ExcelJS from 'exceljs';

import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('Programme marks report (owner 2026-11-29) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, cx: string, teacher: string, sj: string, sj2: string, ss: string;
  let maths: string, physics: string, computing: string, xId: string, stJ: string, stJ2: string, stS: string;
  let qTest: string, pTest: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const T = '/api/v1/admin/tests';
  const ME = '/api/v1/me/tests';
  const MT = '/api/v1/marking/tasks';
  const MK = '/api/v1/marking';
  const R = '/api/v1/admin/marks-reports';
  const QM = (id: string) => `${T}/${id}/question-marking`;
  const M = (id: string) => `${T}/${id}/marking`;
  const closeNow = (id: string) => p().$executeRaw`UPDATE "Test" SET "closesAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second', "opensAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 hours' WHERE "id" = ${id}`;
  const submit = (token: string, id: string) =>
    http().post(`${ME}/${id}/submission`).set(bearer(token)).send({ clientKey: randomUUID(), typedAnswer: 'My answers' }).expect(201);
  const paperOf = (testId: string, studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
  const firstTask = async (testId: string, studentId: string, order: number) =>
    (await p().testQuestionTask.findFirstOrThrow({ where: { submission: { testId, studentId }, question: { order }, round: 'FIRST' } })).id;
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
  /** Coach X marks one question of a paper (claim, submit). */
  const markQ = async (testId: string, studentId: string, order: number, marks: number) => {
    const code = (await paperOf(testId, studentId)).publicCode;
    await http().post(`${MT}/${code}/q${order}/claim`).set(bearer(cx)).send({}).expect(200);
    await http().post(`${MT}/${code}/q${order}/submit`).set(bearer(cx)).send({ marks }).expect(200);
  };
  const report = (token: string, body: object) => http().post(`${R}/report`).set(bearer(token)).send(body);

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.TEACHERS_ENABLED = 'true';
    process.env.QUESTION_MARKING_ENABLED = 'true';
    ctx = await createTestApp();
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS_REP', name: 'Physics', sortOrder: 2 } })).id;
    computing = (await p().discipline.create({ data: { code: 'COMPUTING_REP', name: 'Computing', sortOrder: 3 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR' | 'TEACHER') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    const hmId = await mk('mr.head', 'HEAD_COACH');
    await p().programmeMembership.create({ data: { userId: hmId, disciplineId: maths, source: 'MANUAL' } });
    xId = await mk('mr.x', 'MENTOR');
    await mk('mr.teacher', 'TEACHER');
    stJ = ctx.ids.studentJunior; stJ2 = ctx.ids.studentJunior2; stS = ctx.ids.studentSenior;
    admin = await login(ctx, 'admin');
    hm = await login(ctx, 'mr.head');
    cx = await login(ctx, 'mr.x');
    teacher = await login(ctx, 'mr.teacher');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2'); ss = await login(ctx, 'student.s');
    for (const subjectId of [maths, physics, computing]) await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: xId, subjectId }).expect(201);

    // Mathematics, question marking.
    qTest = await newTest('Maths Round 2', maths, [10, 5, 10]);
    await http().patch(`${QM(qTest)}/mode`).set(bearer(hm)).send({ mode: 'QUESTION' }).expect(200);
    for (const q of await p().testQuestion.findMany({ where: { testId: qTest } })) {
      await http().put(`${QM(qTest)}/questions/${q.id}/markers`).set(bearer(hm)).send({ add: [xId] }).expect(200);
    }
    await submit(sj, qTest); await submit(sj2, qTest); await submit(ss, qTest);
    await closeNow(qTest);
    await http().post(`${QM(qTest)}/tasks/generate`).set(bearer(hm)).send({}).expect(200);
    // student.j: 4, 0, 10 — all approved.
    for (const [order, marks] of [[1, 4], [2, 0], [3, 10]] as const) {
      await markQ(qTest, stJ, order, marks);
      await http().post(`${QM(qTest)}/tasks/${await firstTask(qTest, stJ, order)}/approve`).set(bearer(hm)).send({}).expect(200);
    }
    // student.j2: Q1 submitted (awaiting the Head Coach); Q2 returned; Q3 untouched.
    await markQ(qTest, stJ2, 1, 6);
    await markQ(qTest, stJ2, 2, 3);
    await http().post(`${QM(qTest)}/tasks/${await firstTask(qTest, stJ2, 2)}/return`).set(bearer(hm)).send({ reason: 'Recheck part (b).' }).expect(200);

    // Physics, paper marking: one paper, marked 7 + 9 by X, not yet approved.
    pTest = await newTest('Physics Round 1', physics, [10, 15]);
    await submit(sj, pTest);
    await closeNow(pTest);
    await http().post(`${M(pTest)}/distribute`).set(bearer(admin)).send({ coachIds: [xId] }).expect(200);
    const pq = (await p().testQuestion.findMany({ where: { testId: pTest }, orderBy: { order: 'asc' } })).map((q) => q.id);
    const code = (await paperOf(pTest, stJ)).publicCode;
    await http().post(`${MK}/submissions/${code}/marking/submit`).set(bearer(cx)).send({ scores: [{ questionId: pq[0], marks: 7 }, { questionId: pq[1], marks: 9 }] }).expect(200);
  }, 180_000);
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.TEACHERS_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    await ctx?.app.close();
  });

  it('question marking: "—" for unmarked or unapproved, 0 for a genuine zero, the total only when every question is approved — and equal to the results total', async () => {
    const r = (await report(admin, { programmeId: maths, testIds: [qTest], columns: ['fullName', 'paperCode', 'level'], options: { showDetails: true } }).expect(200)).body;
    // The paper code is no longer shown (owner 2026-11-30), even when an older layout still asks for it.
    expect(r.columns.map((c: any) => [c.key, c.label])).toEqual([['fullName', 'Student'], ['level', 'Olympiad level']]);
    expect(r.header.programme.name).toBe('Mathematics');
    expect(r.questions.map((q: any) => q.label)).toEqual(['Q1 (10)', 'Q2 (5)', 'Q3 (10)']);
    expect(r.rows).toHaveLength(3);                                         // every student who submitted, marked or not
    const row = (studentId: string) => r.rows.find((x: any) => x.studentId === studentId);
    const j = row(stJ), j2 = row(stJ2), s = row(stS);
    expect(j.cells.map((c: any) => c.text)).toEqual(['4', '0', '10']);      // a genuine zero is 0
    expect(j.total).toBe(14);
    const composed = await p().testSubmission.findUniqueOrThrow({ where: { id: j.submissionId }, select: { finalMarking: { select: { totalMarks: true } } } });
    expect(Number(composed.finalMarking!.totalMarks)).toBe(j.total);       // the results system's total
    expect(j2.cells.map((c: any) => [c.text, c.state])).toEqual([['—', 'SUBMITTED_FOR_REVIEW'], ['—', 'RETURNED'], ['—', 'AWAITING_MARKING']]);
    expect([j2.total, j2.totalText]).toEqual([null, '—']);                  // incomplete: no total
    expect(s.cells.every((c: any) => c.text === '—')).toBe(true);
    expect([s.totalText, s.progress]).toEqual(['—', 'NOT_STARTED']);
    // The proposed mark is shown as proposed, never as final.
    expect(j2.details[0]).toMatchObject({ first: { marks: 6, status: 'SUBMITTED' }, final: null });
    expect(j.details[1]).toMatchObject({ headCoach: { marks: 0, how: 'Approved as marked' }, final: 0 });
    // Columns in the chosen order.
    expect(Object.keys(j.info)).toEqual(['fullName', 'level']);
    expect(j).not.toHaveProperty('_all');
  });

  it('question analysis and summaries use approved marks only, with the population stated', async () => {
    const r = (await report(admin, { programmeId: maths, testIds: [qTest] }).expect(200)).body;
    const [a1, a2] = r.analysis;
    expect(a1).toMatchObject({ order: 1, submitted: 3, approved: 1, awaiting: 2, average: 4, highest: 4, lowest: 4, zeroCount: 0 });
    expect(a2).toMatchObject({ order: 2, approved: 1, zeroCount: 1, zeroPercent: 100, fullCount: 0 });
    expect(r.summary).toMatchObject({ submitted: 3, fullyMarked: 1, awaiting: 2, maxTotal: 25 });
    expect(r.summary.population).toMatch(/FINAL APPROVED/);
    expect(r.summary.distribution.find((d: any) => d.band === '50–74%').students).toBe(1);  // 14 of 25
  });

  it('paper marking: "—" until the Head Coach approves; then the marks and the final marking\'s total', async () => {
    const before = (await report(admin, { programmeId: physics, testIds: [pTest] }).expect(200)).body;
    expect(before.rows[0].cells.map((c: any) => [c.text, c.state])).toEqual([['—', 'SUBMITTED_FOR_REVIEW'], ['—', 'SUBMITTED_FOR_REVIEW']]);
    expect(before.rows[0].totalText).toBe('—');
    const sub = await paperOf(pTest, stJ);
    await http().post(`${M(pTest)}/submissions/${sub.id}/approve`).set(bearer(admin)).send({}).expect(200);
    const after = (await report(admin, { programmeId: physics, testIds: [pTest], options: { showDetails: true } }).expect(200)).body;
    expect(after.rows[0].cells.map((c: any) => c.text)).toEqual(['7', '9']);
    const fin = await p().testSubmission.findUniqueOrThrow({ where: { id: sub.id }, select: { finalMarking: { select: { totalMarks: true } } } });
    expect(after.rows[0].total).toBe(Number(fin.finalMarking!.totalMarks));
    expect(after.rows[0].total).toBe(16);
    expect(after.rows[0].details[0]).toMatchObject({ first: { marks: 7 }, final: 7 });
  });

  it('programmes stay apart: a test of another programme is refused; each programme lists only its own tests', async () => {
    expect(await status(report(admin, { programmeId: maths, testIds: [pTest] }))).toEqual([400, 'TEST_NOT_IN_PROGRAMME']);
    const o = (await http().get(`${R}/options`).query({ programmeId: physics }).set(bearer(admin)).expect(200)).body;
    expect(o.tests.map((t: any) => t.id)).toEqual([pTest]);
    const c = (await http().get(`${R}/options`).query({ programmeId: computing }).set(bearer(admin)).expect(200)).body;
    expect(c.tests).toEqual([]);
  });

  it('only compatible tests share a report; paging keeps the analysis over every row', async () => {
    const other = await newTest('Maths other shape', maths, [10, 10]);
    expect(await status(report(admin, { programmeId: maths, testIds: [qTest, other] }))).toEqual([400, 'INCOMPATIBLE_TESTS']);
    const page = (await report(admin, { programmeId: maths, testIds: [qTest], limit: 2, page: 1 }).expect(200)).body;
    expect([page.rows.length, page.meta.total, page.summary.submitted]).toEqual([2, 3, 3]);
  });

  it('access: Administrator every programme; the Head Coach only the programmes they head; Coach and Teacher refused', async () => {
    await report(hm, { programmeId: maths, testIds: [qTest] }).expect(200);
    expect(await status(report(hm, { programmeId: physics, testIds: [pTest] }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    const o = (await http().get(`${R}/options`).set(bearer(hm)).expect(200)).body;
    expect(o.programmes.map((x: any) => x.id)).toEqual([maths]);
    for (const token of [cx, teacher]) {
      expect((await report(token, { programmeId: maths, testIds: [qTest] })).status).toBe(403);
      expect((await http().get(`${R}/options`).set(bearer(token))).status).toBe(403);
    }
  });

  it('saved layouts: save, change the order, reuse on another test of the programme; only the author or an Administrator edits; never a custom report', async () => {
    const t = (await http().post(`${R}/templates`).set(bearer(hm)).send({ name: 'Mathematics — Detailed Student Report', programmeId: maths, columns: ['schoolName', 'fullName', 'level'], options: { showStatus: true } }).expect(201)).body;
    expect(t).toMatchObject({ programmeId: maths, columns: ['schoolName', 'fullName', 'level'], options: { showStatus: true }, canEdit: true });
    const u = (await http().put(`${R}/templates/${t.id}`).set(bearer(hm)).send({ name: t.name, programmeId: maths, columns: ['level', 'fullName'] }).expect(200)).body;
    expect(u.columns).toEqual(['level', 'fullName']);
    const list = (await http().get(`${R}/templates`).query({ programmeId: maths }).set(bearer(admin)).expect(200)).body;
    expect(list.map((x: any) => x.id)).toContain(t.id);
    // Reuse on another test of the same programme: the columns come out in the saved order.
    const another = await newTest('Maths Round 3', maths, [10, 5, 10]);
    const r = (await report(admin, { programmeId: maths, testIds: [another], columns: u.columns }).expect(200)).body;
    expect(r.columns.map((c: any) => c.key)).toEqual(['level', 'fullName']);
    // An Administrator's layout: the Head Coach cannot change it (duplicate instead).
    const a = (await http().post(`${R}/templates`).set(bearer(admin)).send({ name: 'Mathematics — School Performance', programmeId: maths, columns: ['schoolName'] }).expect(201)).body;
    expect(await status(http().put(`${R}/templates/${a.id}`).set(bearer(hm)).send({ name: 'x x x', programmeId: maths, columns: ['fullName'] }))).toEqual([403, 'TEMPLATE_NOT_YOURS']);
    expect(await status(http().post(`${R}/templates`).set(bearer(hm)).send({ name: 'Physics layout', programmeId: physics, columns: ['fullName'] }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    // Never listed among custom reports.
    const custom = (await http().get('/api/v1/reports').set(bearer(admin)).expect(200)).body;
    expect(custom.map((x: any) => x.id)).not.toContain(t.id);
    await http().delete(`${R}/templates/${t.id}`).set(bearer(hm)).expect(200);
    expect((await http().get(`${R}/templates`).query({ programmeId: maths }).set(bearer(admin)).expect(200)).body.map((x: any) => x.id)).not.toContain(t.id);
  });

  it('exports: Excel with the four sheets (same rows and marks), PDF for the test and for one student; audited', async () => {
    const body = { programmeId: maths, testIds: [qTest], columns: ['fullName', 'schoolName'], options: { showStatus: true } };
    const x = await http().post(`${R}/export`).set(bearer(admin)).send({ ...body, format: 'xlsx' }).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Student Performance', 'Question Analysis', 'Marking Details', 'Summary']);
    const s1 = wb.getWorksheet('Student Performance')!;
    const head = (s1.getRow(6).values as unknown[]).slice(1);
    // Owner §13 order: student information, question marks and marking details, total, Suspected to Cheat, Coming to Camp, Submitted Paper.
    expect(head).toEqual(['Student', 'School', 'Q1 (10)', 'Q2 (5)', 'Q3 (10)', 'Q1 status', 'Q2 status', 'Q3 status', 'Marking progress', 'Total (25)', 'Suspected to Cheat', 'Coming to Camp', 'Submitted Paper']);
    const values = [7, 8, 9].map((r) => { const v = s1.getRow(r).values as unknown[]; return [...v.slice(3, 6), v[10]]; });
    expect(values).toContainEqual([4, 0, 10, 14]);                         // numbers stay numbers; the zero is 0
    expect(values).toContainEqual(['—', '—', '—', '—']);
    const pdf = await http().post(`${R}/export`).set(bearer(admin)).send({ ...body, format: 'pdf' }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    const one = await http().post(`${R}/export`).set(bearer(admin)).send({ ...body, format: 'pdf', submissionId: (await paperOf(qTest, stJ)).id }).expect(200);
    expect(one.headers['content-disposition']).toMatch(/\.pdf"/);
    expect(await p().auditLog.count({ where: { action: 'REPORT_EXPORTED', entity: 'MarksReport' } })).toBeGreaterThanOrEqual(3);
  });

  // ── Suspected to Cheat / Coming to Camp (owner 2026-11-30, §13) ────────────────────────────────────────────────────
  const F = (id: string) => `${R}/flags/${id}`;
  const CF = (code: string) => `${MK}/papers/${code}/flags`;

  it('flags: every paper starts Not assessed / Not decided; the columns follow the total, the paper link last', async () => {
    const r = (await report(admin, { programmeId: maths, testIds: [qTest] }).expect(200)).body;
    expect(r.tail.map((t: any) => t.label)).toEqual(['Suspected to Cheat', 'Coming to Camp', 'Submitted Paper']);
    for (const row of r.rows) {
      expect(row.flags).toMatchObject({ suspectedCheating: 'NOT_ASSESSED', cheatingLabel: 'Not assessed', comingToCamp: 'NOT_DECIDED', campLabel: 'Not decided', cheatingBy: null, campBy: null });
      expect(row.flags).not.toHaveProperty('cheatingNote');
      expect(row.paperUrl.endsWith(`/admin/marks-reports?programme=${maths}&test=${qTest}&paper=${row.submissionId}`)).toBe(true);
    }
    const h = (await report(hm, { programmeId: maths, testIds: [qTest] }).expect(200)).body;
    expect(h.rows[0].paperUrl).toContain('/mentor/marks-reports?');
    const off = (await report(admin, { programmeId: maths, testIds: [qTest], options: { showPaper: false, showCamp: false, showCheatingNote: true } }).expect(200)).body;
    expect(off.tail.map((t: any) => t.key)).toEqual(['suspectedCheating', 'cheatingNote']);
  });

  it('flags: the Head Coach records them (who, when, note with Yes); marks and totals never change; every change is audited', async () => {
    const sub = await paperOf(qTest, stJ);
    const before = (await report(admin, { programmeId: maths, testIds: [qTest] }).expect(200)).body.rows.find((x: any) => x.submissionId === sub.id);
    const v = (await http().put(F(sub.id)).set(bearer(hm)).send({ suspectedCheating: 'YES', cheatingNote: '  Same unusual method as the neighbouring paper.  ', comingToCamp: 'YES' }).expect(200)).body;
    expect(v).toMatchObject({ paperCode: sub.publicCode, suspectedCheating: 'YES', cheatingNote: 'Same unusual method as the neighbouring paper.', cheatingBy: 'mr.head Test', comingToCamp: 'YES', campBy: 'mr.head Test' });
    expect(v.cheatingAt).toBeTruthy();
    expect(v.history.map((x: any) => [x.field, x.from, x.to])).toEqual(expect.arrayContaining([['SUSPECTED_CHEATING', 'NOT_ASSESSED', 'YES'], ['COMING_TO_CAMP', 'NOT_DECIDED', 'YES']]));
    // Nothing about the marks moved.
    const after = (await report(admin, { programmeId: maths, testIds: [qTest] }).expect(200)).body.rows.find((x: any) => x.submissionId === sub.id);
    expect([after.cells, after.total]).toEqual([before.cells, before.total]);
    expect(after.flags).toMatchObject({ suspectedCheating: 'YES', campLabel: 'Yes', cheatingBy: 'mr.head Test' });
    // A note needs Yes; No clears the note; saving the same values writes nothing.
    expect(await status(http().put(F(sub.id)).set(bearer(hm)).send({ suspectedCheating: 'NO', cheatingNote: 'still a note' }))).toEqual([400, 'NOTE_NEEDS_YES']);
    const no = (await http().put(F(sub.id)).set(bearer(admin)).send({ suspectedCheating: 'NO' }).expect(200)).body;
    expect([no.suspectedCheating, no.cheatingNote, no.comingToCamp, no.campBy]).toEqual(['NO', null, 'YES', 'mr.head Test']);
    expect(no.cheatingBy).not.toBe('mr.head Test');
    const n = await p().auditLog.count({ where: { action: 'SUBMISSION_FLAG_CHANGED', entityId: sub.id } });
    expect(n).toBe(3);
    await http().put(F(sub.id)).set(bearer(admin)).send({ suspectedCheating: 'NO', comingToCamp: 'YES' }).expect(200);
    expect(await p().auditLog.count({ where: { action: 'SUBMISSION_FLAG_CHANGED', entityId: sub.id } })).toBe(n);
    const last = await p().auditLog.findFirstOrThrow({ where: { action: 'SUBMISSION_FLAG_CHANGED', entityId: sub.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    expect(last.metadata).toMatchObject({ field: 'SUSPECTED_CHEATING', from: 'YES', to: 'NO', note: null, previousNote: 'Same unusual method as the neighbouring paper.' });
    // Back to Yes for the later checks.
    await http().put(F(sub.id)).set(bearer(hm)).send({ suspectedCheating: 'YES', cheatingNote: 'Copied working.' }).expect(200);
  });

  it('flags: a marking Coach of the subject records them by paper code; others are refused; the Head Coach only for subjects they head', async () => {
    const j2 = await paperOf(qTest, stJ2);
    const v = (await http().put(CF(j2.publicCode)).set(bearer(cx)).send({ comingToCamp: 'NO' }).expect(200)).body;
    expect([v.comingToCamp, v.campBy]).toEqual(['NO', 'mr.x Test']);
    await http().get(CF(j2.publicCode)).set(bearer(hm)).expect(200);
    // A coach with no programme or authorisation in Mathematics, a Teacher, a Student: refused.
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    await p().user.create({ data: { username: 'mr.other', firstName: 'Other', lastName: 'Coach', email: 'mr.other@test.local', role: 'MENTOR', passwordHash: hash, activatedAt: new Date() } });
    const other = await login(ctx, 'mr.other');
    expect(await status(http().put(CF(j2.publicCode)).set(bearer(other)).send({ comingToCamp: 'YES' }))).toEqual([403, 'FLAGS_FORBIDDEN']);
    expect((await http().get(CF(j2.publicCode)).set(bearer(teacher))).status).toBe(403);
    expect((await http().get(CF(j2.publicCode)).set(bearer(sj))).status).toBe(403);
    expect((await http().get(F(j2.id)).set(bearer(cx))).status).toBe(403);                 // the report route stays Head Coach / Administrator
    const phys = await paperOf(pTest, stJ);
    expect(await status(http().put(F(phys.id)).set(bearer(hm)).send({ comingToCamp: 'YES' }))).toEqual([403, 'FLAGS_FORBIDDEN']);
    expect(await status(http().get(CF('NO-SUCH')).set(bearer(cx)))).toEqual([404, 'SUBMISSION_NOT_FOUND']);
  });

  it('flags: report filters, the note only on request, summary counts, Excel columns with the Open paper link', async () => {
    const yes = (await report(admin, { programmeId: maths, testIds: [qTest], filters: { suspectedCheating: 'YES' } }).expect(200)).body;
    expect(yes.rows.map((r: any) => r.studentId)).toEqual([stJ]);
    const undecided = (await report(admin, { programmeId: maths, testIds: [qTest], filters: { comingToCamp: 'NOT_DECIDED' } }).expect(200)).body;
    expect(undecided.rows.map((r: any) => r.studentId)).toEqual([stS]);
    const noted = (await report(admin, { programmeId: maths, testIds: [qTest], options: { showCheatingNote: true } }).expect(200)).body;
    expect(noted.rows.find((r: any) => r.studentId === stJ).flags.cheatingNote).toBe('Copied working.');
    expect(noted.summary.suspectedCheating).toEqual([{ value: 'YES', label: 'Yes', students: 1 }, { value: 'NO', label: 'No', students: 0 }, { value: 'NOT_ASSESSED', label: 'Not assessed', students: 2 }]);
    expect(noted.summary.comingToCamp.map((x: any) => x.students)).toEqual([1, 1, 1]);
    const x = await http().post(`${R}/export`).set(bearer(admin)).send({ programmeId: maths, testIds: [qTest], columns: ['fullName'], format: 'xlsx' }).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    const s1 = wb.getWorksheet('Student Performance')!;
    const head = (s1.getRow(6).values as unknown[]).slice(1);
    expect(head.slice(-5)).toEqual(['Marking progress', 'Total (25)', 'Suspected to Cheat', 'Coming to Camp', 'Submitted Paper']);
    const rows = [7, 8, 9].map((r) => (s1.getRow(r).values as unknown[]).slice(1));
    expect(rows.map((r) => r.slice(-3, -1))).toContainEqual(['Yes', 'Yes']);
    const link = s1.getRow(7).getCell(head.length).value as { text: string; hyperlink: string };
    expect(link.text).toBe('Open paper');
    expect(link.hyperlink).toMatch(/\/admin\/marks-reports\?programme=.*&paper=/);
    const summary = wb.getWorksheet('Summary')!;
    const figures = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((r) => String(summary.getRow(r).getCell(1).value ?? ''));
    expect(figures).toContain('Suspected to Cheat: Yes');
    expect(figures).toContain('Coming to Camp: Not decided');
    const pdf = await http().post(`${R}/export`).set(bearer(admin)).send({ programmeId: maths, testIds: [qTest], format: 'pdf' }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('filters (owner 2026-11-30): Level is the registration class; any column, the total, a question or a decision can be filtered', async () => {
    const o = (await http().get(`${R}/options`).query({ programmeId: maths }).set(bearer(hm)).expect(200)).body;
    expect(o.columns.map((c: any) => c.key)).not.toContain('paperCode');
    expect(o.columns.find((c: any) => c.key === 'grade').label).toBe('Level');
    expect(o.defaultColumns).toEqual(['fullName', 'schoolName', 'grade']);
    expect(o.grades.map((g: any) => g.value)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
    await p().user.update({ where: { id: stJ }, data: { gradeLevel: 'S2' } });
    await p().user.update({ where: { id: stJ2 }, data: { gradeLevel: 'S4' } });
    const def = (await report(hm, { programmeId: maths, testIds: [qTest] }).expect(200)).body;
    expect(def.columns.map((c: any) => c.label)).toEqual(['Student', 'School', 'Level']);
    expect(def.rows.find((r: any) => r.studentId === stJ).info.grade).toBe('S2');
    expect(def.summary.byLevel.map((g: any) => g.group)).toEqual(expect.arrayContaining(['S2', 'S4']));
    const ids = async (filters: object) => (await report(hm, { programmeId: maths, testIds: [qTest], filters }).expect(200)).body.rows.map((r: any) => r.studentId).sort();
    expect(await ids({ grade: 'S4' })).toEqual([stJ2]);
    expect(await ids({ conditions: [{ field: 'total', op: 'atLeast', value: '10' }] })).toEqual([stJ]);
    expect(await ids({ conditions: [{ field: 'total', op: 'atMost', value: '10' }] })).toEqual([]);          // no total, no match
    expect(await ids({ conditions: [{ field: 'q2', op: 'is', value: '0' }] })).toEqual([stJ]);
    expect(await ids({ conditions: [{ field: 'q1', op: 'is', value: '—' }] })).toEqual([stJ2, stS].sort());
    expect(await ids({ conditions: [{ field: 'grade', op: 'is', value: 's2' }] })).toEqual([stJ]);
    expect(await ids({ conditions: [{ field: 'schoolName', op: 'contains', value: 'TEST' }, { field: 'suspectedCheating', op: 'is', value: 'Not assessed' }] })).toEqual([stJ2, stS].sort());
    expect(await ids({ conditions: [{ field: 'comingToCamp', op: 'is', value: 'yes' }] })).toEqual([stJ]);
    expect((await report(hm, { programmeId: maths, testIds: [qTest], filters: { conditions: [{ field: 'total', op: 'bigger', value: '1' }] } })).status).toBe(400);
  });

  it('flags never reach a public student profile', async () => {
    const res = await http().get(`/api/v1/students/${stJ}/profile`).set(bearer(sj2));
    expect(JSON.stringify(res.body)).not.toMatch(/cheat|Copied working|camp/i);
    const own = await http().get('/api/v1/me/profile').set(bearer(sj));
    expect(JSON.stringify(own.body)).not.toMatch(/cheat|Copied working|camp/i);
  });

  // ── Coaches given the report by the Head Coach; proposed mark changes (owner 2026-11-30) ─────────────────────────────
  const CR = '/api/v1/marking/marks-reports';
  let otherToken = '';
  const other0 = () => otherToken;

  it('access: off by default; the Head Coach (own subjects) or an Administrator switches it on per Coach and subject', async () => {
    const before = (await http().get(`${R}/access`).query({ programmeId: maths }).set(bearer(hm)).expect(200)).body;
    expect(before.find((c: any) => c.username === 'mr.x')).toMatchObject({ granted: false });
    expect((await http().get(`${CR}/options`).set(bearer(cx)).expect(200)).body.programmes).toEqual([]);
    expect(await status(http().post(`${CR}/report`).set(bearer(cx)).send({ programmeId: maths, testIds: [qTest] }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    const after = (await http().put(`${R}/access`).set(bearer(hm)).send({ programmeId: maths, coachId: xId, granted: true }).expect(200)).body;
    expect(after.find((c: any) => c.username === 'mr.x')).toMatchObject({ granted: true, grantedBy: 'mr.head Test' });
    expect(await status(http().put(`${R}/access`).set(bearer(hm)).send({ programmeId: physics, coachId: xId, granted: true }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    await http().put(`${R}/access`).set(bearer(admin)).send({ programmeId: physics, coachId: xId, granted: true }).expect(200);
    expect(await status(http().put(`${R}/access`).set(bearer(admin)).send({ programmeId: maths, coachId: (await p().user.findFirstOrThrow({ where: { username: 'mr.head' } })).id, granted: true }))).toEqual([400, 'NOT_A_COACH']);
    expect(await p().auditLog.count({ where: { action: 'MARKS_REPORT_ACCESS_GRANTED' } })).toBe(2);
    // With access: the report, filters, exports and papers of those subjects only.
    const o = (await http().get(`${CR}/options`).set(bearer(cx)).expect(200)).body;
    expect(o.programmes.map((x: any) => x.id).sort()).toEqual([maths, physics].sort());
    const r = (await http().post(`${CR}/report`).set(bearer(cx)).send({ programmeId: maths, testIds: [qTest], filters: { conditions: [{ field: 'total', op: 'atLeast', value: '1' }] } }).expect(200)).body;
    expect(r.rows.map((x: any) => x.studentId)).toEqual([stJ]);
    expect(r.rows[0].paperUrl).toContain('/mentor/marks-reports?');
    const sub = await paperOf(qTest, stJ);
    expect((await http().get(`${CR}/papers/${qTest}/${sub.id}`).set(bearer(cx)).expect(200)).body.publicCode).toBe(sub.publicCode);
    await http().post(`${CR}/export`).set(bearer(cx)).send({ programmeId: maths, testIds: [qTest], format: 'pdf' }).expect(200);
    await http().put(`${CR}/flags/${sub.id}`).set(bearer(cx)).send({ comingToCamp: 'YES' }).expect(200);
    // Another coach without access: refused everywhere.
    const other = await login(ctx, 'mr.other');
    otherToken = other;
    expect(await status(http().get(`${CR}/papers/${qTest}/${sub.id}`).set(bearer(other)))).toEqual([403, 'REPORT_ACCESS_REQUIRED']);
    expect(await status(http().post(`${CR}/report`).set(bearer(other)).send({ programmeId: maths, testIds: [qTest] }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    expect((await http().get(`${R}/access`).query({ programmeId: maths }).set(bearer(cx))).status).toBe(403);
  });

  it('mark changes, question marking: a Coach proposes, nothing changes until the Head Coach approves; then the decision is ADJUSTED and the total follows', async () => {
    const sub = await paperOf(qTest, stJ);
    const propose = (body: object) => http().post(`${CR}/mark-changes`).set(bearer(cx)).send({ submissionId: sub.id, reason: 'Part (b) was correct.', ...body });
    const c = (await propose({ questionOrder: 1, newMarks: 5.5 }).expect(201)).body;
    expect(c).toMatchObject({ status: 'PENDING', question: 1, oldMarks: 4, newMarks: 5.5, requestedBy: 'mr.x Test', student: 'student.j Test' });
    expect(await status(propose({ questionOrder: 1, newMarks: 6 }))).toEqual([409, 'CHANGE_ALREADY_PENDING']);
    expect(await status(propose({ questionOrder: 1, newMarks: 11 }))).toEqual([400, 'MARKS_OUT_OF_RANGE']);
    expect(await status(propose({ questionOrder: 3, newMarks: 10 }))).toEqual([400, 'MARK_UNCHANGED']);
    const j2 = await paperOf(qTest, stJ2);
    expect(await status(http().post(`${CR}/mark-changes`).set(bearer(cx)).send({ submissionId: j2.id, questionOrder: 1, newMarks: 2, reason: 'xyz' }))).toEqual([409, 'MARK_NOT_APPROVED']);
    // Pending: the report is unchanged.
    const row = async () => (await report(hm, { programmeId: maths, testIds: [qTest] }).expect(200)).body.rows.find((x: any) => x.studentId === stJ);
    expect((await row()).cells[0].text).toBe('4');
    // The Head Coach sees it; an Administrator sees it but cannot decide.
    expect((await http().get(`${R}/mark-changes`).query({ programmeId: maths, status: 'PENDING' }).set(bearer(hm)).expect(200)).body.map((x: any) => x.id)).toEqual([c.id]);
    expect((await http().get(`${R}/mark-changes`).set(bearer(admin)).expect(200)).body.map((x: any) => x.id)).toContain(c.id);
    expect((await http().post(`${R}/mark-changes/${c.id}/approve`).set(bearer(admin)).send({})).status).toBe(403);
    expect((await http().post(`${R}/mark-changes/${c.id}/approve`).set(bearer(cx)).send({})).status).toBe(403);
    const before = (await p().testSubmission.findUniqueOrThrow({ where: { id: sub.id }, select: { finalMarkingId: true } })).finalMarkingId;
    const done = (await http().post(`${R}/mark-changes/${c.id}/approve`).set(bearer(hm)).send({ note: 'Agreed.' }).expect(200)).body;
    expect(done).toMatchObject({ status: 'APPROVED', decidedBy: 'mr.head Test', decisionNote: 'Agreed.' });
    const after = await row();
    expect([after.cells[0].text, after.total]).toEqual(['5.5', 15.5]);
    const fin = await p().testSubmission.findUniqueOrThrow({ where: { id: sub.id }, select: { finalMarkingId: true, finalMarking: { select: { totalMarks: true, kind: true } } } });
    expect(fin.finalMarkingId).not.toBe(before);
    expect([Number(fin.finalMarking!.totalMarks), fin.finalMarking!.kind]).toEqual([15.5, 'COMPOSED']);
    const decisions = await p().testQuestionDecision.findMany({ where: { task: { submissionId: sub.id, question: { order: 1 }, round: 'FIRST' } }, orderBy: { decidedAt: 'asc' } });
    expect(decisions.map((d) => [d.source, Number(d.marks), d.supersededAt === null])).toEqual([['APPROVED_AS_MARKED', 4, false], ['ADJUSTED', 5.5, true]]);
    expect(await p().auditLog.count({ where: { action: 'MARK_CHANGE_APPROVED', entityId: c.id } })).toBe(1);
    expect(await status(http().post(`${R}/mark-changes/${c.id}/reject`).set(bearer(hm)).send({}))).toEqual([409, 'CHANGE_ALREADY_DECIDED']);
    // Reject and withdraw change nothing.
    const r2 = (await propose({ questionOrder: 2, newMarks: 1 }).expect(201)).body;
    await http().post(`${R}/mark-changes/${r2.id}/reject`).set(bearer(hm)).send({ note: 'Zero is right.' }).expect(200);
    const w = (await propose({ questionOrder: 2, newMarks: 2 }).expect(201)).body;
    expect(await status(http().post(`${CR}/mark-changes/${w.id}/withdraw`).set(bearer(other0())))).toEqual([403, 'NOT_YOUR_PROPOSAL']);
    expect((await http().post(`${CR}/mark-changes/${w.id}/withdraw`).set(bearer(cx)).expect(200)).body.status).toBe('WITHDRAWN');
    expect((await row()).cells[1].text).toBe('0');
    const mine = (await http().get(`${CR}/mark-changes`).set(bearer(cx)).expect(200)).body;
    expect(mine.map((x: any) => x.status).sort()).toEqual(['APPROVED', 'REJECTED', 'WITHDRAWN']);
  });

  it('mark changes, paper marking: only the subject\'s Head Coach approves; a new ADJUSTMENT marking with the change logged; a stale proposal is refused', async () => {
    const sub = await paperOf(pTest, stJ);
    const c = (await http().post(`${CR}/mark-changes`).set(bearer(cx)).send({ submissionId: sub.id, questionOrder: 2, newMarks: 8, reason: 'Unit error was penalised twice.' }).expect(201)).body;
    expect(c).toMatchObject({ oldMarks: 9, newMarks: 8 });
    expect(await status(http().post(`${R}/mark-changes/${c.id}/approve`).set(bearer(hm)).send({}))).toEqual([403, 'HEAD_COACH_ONLY']);
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const ph = (await p().user.create({ data: { username: 'mr.phead', firstName: 'mr.phead', lastName: 'Test', email: 'mr.phead@test.local', role: 'HEAD_COACH', passwordHash: hash, activatedAt: new Date() } })).id;
    await p().programmeMembership.create({ data: { userId: ph, disciplineId: physics, source: 'MANUAL' } });
    const phead = await login(ctx, 'mr.phead');
    await http().post(`${R}/mark-changes/${c.id}/approve`).set(bearer(phead)).send({}).expect(200);
    const fin = await p().testSubmission.findUniqueOrThrow({ where: { id: sub.id }, select: { finalMarking: { select: { kind: true, totalMarks: true, id: true } } } });
    expect([fin.finalMarking!.kind, Number(fin.finalMarking!.totalMarks)]).toEqual(['ADJUSTMENT', 15]);
    const log = await p().testMarkChange.findMany({ where: { markingId: fin.finalMarking!.id } });
    expect(log.map((l) => [Number(l.oldMarks), Number(l.newMarks)])).toEqual([[9, 8]]);
    const r = (await report(admin, { programmeId: physics, testIds: [pTest] }).expect(200)).body;
    expect([r.rows[0].cells.map((x: any) => x.text), r.rows[0].total]).toEqual([['7', '8'], 15]);
    // A proposal made against 8, then the mark moves to 7 through another approved change: the older one is refused.
    const a = (await http().post(`${CR}/mark-changes`).set(bearer(cx)).send({ submissionId: sub.id, questionOrder: 2, newMarks: 7, reason: 'Recount.' }).expect(201)).body;
    await p().markChangeRequest.update({ where: { id: a.id }, data: { oldMarks: 9 } });                 // as if proposed before the last change
    expect((await status(http().post(`${R}/mark-changes/${a.id}/approve`).set(bearer(phead)).send({})))[1]).toBe('MARK_CHANGED_SINCE');
    await http().post(`${R}/mark-changes/${a.id}/reject`).set(bearer(phead)).send({}).expect(200);
  });

  it('access switched off: the Coach loses the report, the papers and new proposals at once', async () => {
    await http().put(`${R}/access`).set(bearer(hm)).send({ programmeId: maths, coachId: xId, granted: false }).expect(200);
    expect(await status(http().post(`${CR}/report`).set(bearer(cx)).send({ programmeId: maths, testIds: [qTest] }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    const sub = await paperOf(qTest, stJ);
    expect(await status(http().get(`${CR}/papers/${qTest}/${sub.id}`).set(bearer(cx)))).toEqual([403, 'REPORT_ACCESS_REQUIRED']);
    expect(await status(http().post(`${CR}/mark-changes`).set(bearer(cx)).send({ submissionId: sub.id, questionOrder: 3, newMarks: 9, reason: 'xyz' }))).toEqual([403, 'REPORT_ACCESS_REQUIRED']);
    expect(await p().auditLog.count({ where: { action: 'MARKS_REPORT_ACCESS_REVOKED' } })).toBe(1);
  });

  it('evidence (only with MR_EVIDENCE_DIR): sample Excel and PDF files for the owner', async () => {
    const dir = process.env.MR_EVIDENCE_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const save = async (name: string, body: object) => {
      const res = await http().post(`${R}/export`).set(bearer(admin)).send(body).buffer(true).parse((r, cb) => {
        const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c)));
      }).expect(200);
      writeFileSync(`${dir}/${name}`, res.body as Buffer);
    };
    const cols = ['fullName', 'schoolName', 'district', 'grade'];
    await save('mathematics-question-marking.xlsx', { programmeId: maths, testIds: [qTest], columns: cols, options: { showStatus: true }, format: 'xlsx' });
    await save('mathematics-question-marking.pdf', { programmeId: maths, testIds: [qTest], columns: cols, format: 'pdf' });
    await save('mathematics-student-report.pdf', { programmeId: maths, testIds: [qTest], columns: cols, format: 'pdf', submissionId: (await paperOf(qTest, stJ)).id });
    await save('physics-paper-marking.xlsx', { programmeId: physics, testIds: [pTest], columns: cols, format: 'xlsx' });
    await save('physics-paper-marking.pdf', { programmeId: physics, testIds: [pTest], columns: cols, format: 'pdf' });
  });
});
