/**
 * Google Workspace integration, stage 5 — student details and new students proposed in a spreadsheet (owner decisions
 * 4 and 5, 2026-12-01), on PostgreSQL with the Google fake and dummy data. Nothing is applied from the spreadsheet:
 * every proposal waits for an Administrator, whose approval goes through the normal account services (the school
 * through the affiliation workflow; a new student by invitation, after a duplicate check).
 */
import { randomUUID } from 'node:crypto';

import { GoogleClient } from '../src/google-workspace/google-client.js';
import { SheetWriterService } from '../src/google-workspace/sheet-writer.service.js';
import { FakeGoogle } from '../src/google-workspace/testing/fake-google.js';
import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const GW = '/api/v1/admin/google-workspace';
const SC = '/api/v1/admin/student-change-requests';

describe('Google Workspace — student details and new students from a spreadsheet (e2e, mocked Google)', () => {
  let ctx: TestContext;
  let fake: FakeGoogle;
  let sa: string, admin: string, hm: string;
  let testId: string, sheetId: string, sid: string, schoolB: string, maths: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const header = () => fake.grid(sid)[0] as string[];
  const col = (h: string) => header().indexOf(h);
  const subId = async (studentId: string) => (await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } })).id;
  const cell = async (studentId: string, h: string) => fake.grid(sid)[fake.rowOf(sid, await subId(studentId))][col(h)];
  const edit = async (studentId: string, h: string, v: string) => fake.userEdit(sid, fake.rowOf(sid, await subId(studentId)), col(h), v);
  const syncNow = async () => (await http().post(`${GW}/sheets/${sheetId}/sync`).set(bearer(sa)).expect(200)).body;
  const pending = (kind?: string) => p().studentChangeRequest.findMany({ where: { status: 'PENDING', ...(kind && { kind: kind as never }) }, orderBy: { createdAt: 'asc' } });
  const approve = (id: string, body: object = {}) => http().post(`${SC}/${id}/approve`).set(bearer(admin)).send(body);
  const newRow = (name: string, code: string, level: string, gender: string) => {
    const r: string[] = Array.from({ length: header().length }, () => '');
    r[col('Student name')] = name; r[col('School code')] = code; r[col('Level')] = level; r[col('Gender')] = gender;
    fake.userAppendRow(sid, r);
    return fake.grid(sid).length - 1;
  };

  beforeAll(async () => {
    process.env.GOOGLE_WORKSPACE_ENABLED = 'true';
    process.env.HEAD_COACHES_ENABLED = 'true';
    ctx = await createTestApp();
    fake = new FakeGoogle();
    fake.addSharedDrive('drive-test', 'ROF Test Drive');
    ctx.app.get(GoogleClient).useForTests(fake);
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    await p().user.create({ data: { username: 'gt.sa', firstName: 'Super', lastName: 'Admin', email: 'gt.sa@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    const hmId = (await p().user.create({ data: { username: 'gt.head', firstName: 'Head', lastName: 'Coach', email: 'gt.head@test.local', role: 'HEAD_COACH', passwordHash: hash, activatedAt: new Date() } })).id;
    await p().programmeMembership.create({ data: { userId: hmId, disciplineId: maths, source: 'MANUAL' } });
    sa = await login(ctx, 'gt.sa'); admin = await login(ctx, 'admin'); hm = await login(ctx, 'gt.head');
    schoolB = (await p().school.create({ data: { name: 'Groupe Scolaire Beta', location: 'Huye', code: '222222' } })).id;
    await p().school.create({ data: { name: 'Twin School', location: 'Musanze', code: '333333' } });
    await p().school.create({ data: { name: 'Twin School', location: 'Rubavu', code: '444444' } });
    const res = await http().post('/api/v1/admin/tests').set(bearer(admin)).send({
      title: 'Mathematics Round 6', subjectId: maths, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: 10,
      questions: [{ prompt: 'Q1', maxMarks: 10 }],
    }).expect(201);
    testId = res.body.id;
    await http().put(`/api/v1/admin/tests/${testId}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`/api/v1/admin/tests/${testId}/publish`).set(bearer(admin)).expect(200);
    for (const u of ['student.j', 'student.s']) {
      await http().post(`/api/v1/me/tests/${testId}/submission`).set(bearer(await login(ctx, u))).send({ clientKey: randomUUID(), typedAnswer: 'answers' }).expect(201);
    }
    await http().put(`${GW}/connection`).set(bearer(sa)).send({ sharedDriveId: 'drive-test' }).expect(200);
    sheetId = (await http().post(`${GW}/sheets`).set(bearer(sa)).send({ testId, year: 2026, roundLabel: 'Round 6' }).expect(202)).body.id;
    await ctx.app.get(SheetWriterService).idle();
    sid = (await p().googleSheet.findUniqueOrThrow({ where: { id: sheetId } })).spreadsheetId!;
  }, 180_000);

  afterAll(async () => {
    delete process.env.GOOGLE_WORKSPACE_ENABLED; delete process.env.HEAD_COACHES_ENABLED;
    ctx?.app.get(GoogleClient).useForTests(null);
    await ctx?.app.close();
  });

  it('a name correction is a proposal: the account is unchanged, the cell returns to the LMS name, the row says it awaits an Administrator', async () => {
    const J = ctx.ids.studentJunior;
    await edit(J, 'Student name', 'Aline Uwase');
    expect(await syncNow()).toMatchObject({ proposed: 1, applied: 0 });
    const [req] = await pending('NAME');
    expect(req).toMatchObject({ studentId: J, sheetId, current: { firstName: 'student.j', lastName: 'Test' }, proposed: { firstName: 'Aline', lastName: 'Uwase' }, requestedByLabel: 'Google Sheets editor (identity not verified)' });
    expect((await p().user.findUniqueOrThrow({ where: { id: J } })).firstName).toBe('student.j');
    expect(await cell(J, 'Student name')).toBe('student.j Test');
    expect(String(await cell(J, 'Sync status'))).toContain("sent for an Administrator's approval");
    expect((await http().get(GW).set(bearer(sa)).expect(200)).body.totals.pendingStudentRequests).toBe(1);
  });

  it('only Administrators decide (not Head Coaches); approval goes through the account service and reaches the sheet', async () => {
    const J = ctx.ids.studentJunior;
    const [req] = await pending('NAME');
    expect((await http().get(SC).set(bearer(hm))).status).toBe(403);
    expect((await http().post(`${SC}/${req.id}/approve`).set(bearer(hm)).send({})).status).toBe(403);
    const list = (await http().get(`${SC}?status=PENDING`).set(bearer(admin)).expect(200)).body;
    expect(list[0]).toMatchObject({ id: req.id, kind: 'NAME', student: 'student.j Test' });
    await approve(req.id, { note: 'Spelling checked with the school' }).expect(200);
    expect(await p().user.findUniqueOrThrow({ where: { id: J }, select: { firstName: true, lastName: true } })).toEqual({ firstName: 'Aline', lastName: 'Uwase' });
    expect(await p().auditLog.count({ where: { action: 'UPDATE_USER', entityId: J } })).toBe(1);
    expect(await p().auditLog.count({ where: { action: 'STUDENT_CHANGE_APPROVED', entityId: req.id } })).toBe(1);
    await syncNow();
    expect(await cell(J, 'Student name')).toBe('Aline Uwase');
    expect(await status(approve(req.id))).toEqual([409, 'STUDENT_CHANGE_NOT_PENDING']);
  });

  it('school: by code (or a unique name), through the affiliation workflow — never a bare schoolId; unknown or ambiguous schools are refused', async () => {
    const S = ctx.ids.studentSenior;
    await edit(S, 'School code', '999999');
    await edit(ctx.ids.studentJunior, 'School code', '12ab');
    expect(await syncNow()).toMatchObject({ rejected: 2, proposed: 0 });
    await edit(S, 'School name', 'twin school');
    expect(await syncNow()).toMatchObject({ rejected: 1 });
    await edit(S, 'School code', '222222');
    expect(await syncNow()).toMatchObject({ proposed: 1 });
    const [req] = await pending('SCHOOL');
    expect(req.proposed).toMatchObject({ schoolId: schoolB, schoolCode: '222222', schoolName: 'Groupe Scolaire Beta' });
    await approve(req.id).expect(200);
    expect((await p().user.findUniqueOrThrow({ where: { id: S } })).schoolId).toBe(schoolB);
    const claim = await p().studentSchoolAffiliation.findFirstOrThrow({ where: { studentId: S, schoolId: schoolB }, orderBy: { createdAt: 'desc' } });
    expect(claim.status).toBe('PENDING');            // the school is verified by the affiliation workflow, as for any change
    await syncNow();
    expect([await cell(S, 'School code'), await cell(S, 'School name')]).toEqual(['222222', 'Groupe Scolaire Beta']);
  });

  it('level and gender: validated, proposed, applied by approval (the division follows the level)', async () => {
    const J = ctx.ids.studentJunior;
    await edit(J, 'Level', 'P6');
    await edit(J, 'Gender', 'unknown');
    expect(await syncNow()).toMatchObject({ rejected: 2 });
    await edit(J, 'Level', 's4');
    await edit(J, 'Gender', 'Female');
    expect(await syncNow()).toMatchObject({ proposed: 2 });
    for (const r of await pending()) await approve(r.id).expect(200);
    const u = await p().user.findUniqueOrThrow({ where: { id: J }, select: { gradeLevel: true, gender: true, divisionId: true } });
    expect([u.gradeLevel, u.gender, u.divisionId]).toEqual(['S4', 'FEMALE', ctx.ids.senior]);
  });

  it('the same proposal is not duplicated; a newer value replaces it; a request on stale details is not approved', async () => {
    const J = ctx.ids.studentJunior;
    await edit(J, 'Student name', 'Aline Mukamana');
    await syncNow();
    await edit(J, 'Student name', 'Aline Mukamana');
    expect(await syncNow()).toMatchObject({ changesSeen: 0 });
    await edit(J, 'Student name', 'Aline Ingabire');
    await syncNow();
    const all = await p().studentChangeRequest.findMany({ where: { kind: 'NAME', studentId: J }, orderBy: { createdAt: 'asc' } });
    expect(all.slice(-2).map((r) => [r.status, (r.proposed as any).lastName])).toEqual([['WITHDRAWN', 'Mukamana'], ['PENDING', 'Ingabire']]);
    await http().patch(`/api/v1/admin/users/${J}`).set(bearer(admin)).send({ lastName: 'Uwimana' }).expect(200);
    expect(await status(approve(all.at(-1)!.id))).toEqual([409, 'STUDENT_CHANGED_SINCE_REQUEST']);
    expect(await status(http().post(`${SC}/${all.at(-1)!.id}/reject`).set(bearer(admin)).send({}))).toEqual([400, 'VALIDATION_FAILED']);
    await http().post(`${SC}/${all.at(-1)!.id}/reject`).set(bearer(admin)).send({ note: 'Name already corrected in the LMS' }).expect(200);
  });

  it('a new student typed in the sheet: validated, queued with a duplicate check; created only on approval, by invitation', async () => {
    const users = await p().user.count();
    const idx = newRow('Jean Habimana', '222222', 'S3', 'Male');
    const bad = newRow('Nobody', '', 'S9', '');
    const r = await syncNow();
    expect(r).toMatchObject({ proposed: 1, rejected: 1 });
    expect(await p().user.count()).toBe(users);
    expect(String(fake.grid(sid)[idx][col('Sync status')])).toContain('New student Jean Habimana sent for an Administrator');
    expect(String(fake.grid(sid)[bad][col('Sync status')])).toContain('first and last name');
    expect(await syncNow()).toMatchObject({ changesSeen: 0 });                 // each row once
    const [req] = await pending('NEW_STUDENT');
    expect(req.proposed).toMatchObject({ firstName: 'Jean', lastName: 'Habimana', gradeLevel: 'S3', gender: 'MALE', schoolId: schoolB, programmeId: maths, testId });
    expect(await status(approve(req.id))).toEqual([400, 'EMAIL_REQUIRED']);
    const done = (await approve(req.id, { email: 'jean.habimana@example.org' }).expect(200)).body;
    const created = await p().user.findUniqueOrThrow({ where: { id: done.studentId } });
    expect(created).toMatchObject({ role: 'STUDENT', firstName: 'Jean', lastName: 'Habimana', gradeLevel: 'S3', gender: 'MALE', schoolId: schoolB, activatedAt: null, passwordHash: null });
    expect(await p().studentSchoolAffiliation.findFirstOrThrow({ where: { studentId: created.id } })).toMatchObject({ status: 'PENDING', schoolId: schoolB });
    expect(await p().programmeMembership.count({ where: { userId: created.id, disciplineId: maths, isActive: true } })).toBe(1);
    expect(await p().auditLog.count({ where: { action: 'INVITE_USER', entityId: created.id } })).toBe(1);
  });

  it('possible duplicates must be confirmed (or the request rejected)', async () => {
    newRow('Jean Habimana', '222222', 'S3', 'Male');                           // the same person typed again on another day
    await p().googleSyncChange.deleteMany({ where: { columnGroup: 'NEW_ROW' } }); // as if it were a new row
    await syncNow();
    const [req] = await pending('NEW_STUDENT');
    expect((req.duplicates as any[]).map((d) => d.name)).toEqual(['Jean Habimana']);
    const r = await approve(req.id, { email: 'jean2@example.org' });
    expect([r.status, r.body.code, r.body.details.duplicates.length]).toEqual([409, 'POSSIBLE_DUPLICATE', 1]);
    await http().post(`${SC}/${req.id}/reject`).set(bearer(admin)).send({ note: 'Same student as the one already invited' }).expect(200);
    expect(await p().user.count({ where: { firstName: 'Jean', lastName: 'Habimana' } })).toBe(1);
  });
  it("review fixes: formulas are never proposed; a corrected new-student row replaces the earlier request; two Administrators deciding at once apply it once", async () => {
    const J = ctx.ids.studentJunior;
    await edit(J, "Student name", "=HYPERLINK(\"http://evil.example\",\"x\") Name");
    expect(await syncNow()).toMatchObject({ rejected: 1, proposed: 0 });
    expect(String(await cell(J, "Sync status"))).toContain("Formulas are not accepted");
    // A typed-in new student, then the same row corrected: one pending request remains.
    const idx = newRow("Claudine Mukeshimana", "222222", "S2", "Female");
    await syncNow();
    fake.userEdit(sid, idx, col("Level"), "S3");
    await syncNow();
    const reqs = await p().studentChangeRequest.findMany({ where: { kind: "NEW_STUDENT", sheetId }, orderBy: { createdAt: "asc" } });
    const mine = reqs.filter((r) => (r.proposed as any).lastName === "Mukeshimana");
    expect(mine.map((r) => [r.status, (r.proposed as any).gradeLevel])).toEqual([["WITHDRAWN", "S2"], ["PENDING", "S3"]]);
    // Two approvals at the same moment: one applies, the other is refused; one account only.
    const pending = mine[1];
    const [a, b] = await Promise.all([approve(pending.id, { email: "claudine@example.org" }), approve(pending.id, { email: "claudine@example.org" })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(["STUDENT_CHANGE_BEING_DECIDED", "STUDENT_CHANGE_NOT_PENDING"]).toContain((a.status === 409 ? a : b).body.code);
    expect(await p().user.count({ where: { firstName: "Claudine", lastName: "Mukeshimana" } })).toBe(1);
    expect((await p().studentChangeRequest.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("APPROVED");
  });

});
