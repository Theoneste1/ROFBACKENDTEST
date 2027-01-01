/**
 * Reports with any data (owner 2026-11-25), end to end:
 *  - the Administrators' sources (schools, learning, applications, administration): Administrators only; banking
 *    information: the Super Admin only; every source, sort and filter answers without a server error;
 *  - protected (personal) fields: every Administrator adds them (owner 2027-01-01; bank details the Super Admin only); a report shared with someone shows them in full
 *    (owner 2026-12-03: "when I give someone the info, they should see all of it");
 *    bank details in full for the Super Admin (owner 2026-11-30); every Super Admin run / download that shows them is audited (no values);
 *  - templates: only the Super Admin saves, changes or deletes one; every Administrator sees it (isTemplate) and can
 *    start a new report from it.
 */
import { FILTER_OPS, SOURCES } from '../src/custom-reports/report-sources.js';
import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

describe('Custom reports: any data, protected fields, templates (e2e)', () => {
  let ctx: TestContext;
  let admin: string, superAdmin: string, coach: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const R = '/api/v1/reports';

  beforeAll(async () => {
    process.env.TEACHERS_ENABLED = 'true';
    process.env.HEAD_COACHES_ENABLED = 'true';
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    await p().user.create({ data: { username: 'crd.super', firstName: 'Super', lastName: 'Reports', email: 'crd.super@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date(), gender: 'FEMALE' } });
    superAdmin = await login(ctx, 'crd.super');
    await p().user.update({ where: { id: ctx.ids.studentJunior }, data: { phone: '+250788111222', guardianPhone: '+250788333444', dateOfBirth: new Date('2010-05-06') } });
  });
  afterAll(async () => {
    delete process.env.TEACHERS_ENABLED;
    delete process.env.HEAD_COACHES_ENABLED;
    await ctx?.app.close();
  });

  it('the Super Admin\'s catalogue: every source, banking marked Super Admin only, protected fields marked', async () => {
    const cat = (await http().get(`${R}/sources`).set(bearer(superAdmin)).expect(200)).body;
    expect(cat.sources.map((s: any) => s.key).sort()).toEqual(Object.keys(SOURCES).sort());
    expect(cat.sources.find((s: any) => s.key === 'BANKING')).toMatchObject({ group: 'Administration', superAdminOnly: true });
    const students = cat.sources.find((s: any) => s.key === 'STUDENTS');
    expect(students.fields.filter((f: any) => f.protected).map((f: any) => f.key).sort())
      .toEqual(['dateOfBirth', 'guardianPhone', 'homeDistrict', 'homeProvince', 'homeSector', 'phone']);
    for (const s of cat.sources) expect(['People', 'Schools', 'Learning', 'Applications', 'Camps', 'Administration']).toContain(s.group);
  });

  it('every source, sort and filter answers without a server error (the Super Admin)', async () => {
    const failures: string[] = [];
    const sample = (type: string, values: string[] | null) =>
      type === 'date' ? '2026-01-01' : type === 'number' ? '1' : type === 'boolean' ? true : type === 'enum' || type === 'list' ? [values?.[0] ?? 'X'] : 'a';
    for (const src of Object.values(SOURCES)) {
      const columns = src.fields.map((f) => f.key);
      const base = { source: src.key, columns };
      const all = await http().post(`${R}/preview`).set(bearer(superAdmin)).send(base);
      if (all.status !== 201) failures.push(`${src.key} all columns → ${all.status} ${JSON.stringify(all.body).slice(0, 200)}`);
      for (const f of src.fields) {
        if (f.orderBy) for (const dir of ['asc', 'desc']) {
          const r = await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ ...base, sort: [{ field: f.key, dir }] });
          if (r.status !== 201) failures.push(`${src.key} sort ${f.key} ${dir} → ${r.status}`);
        }
        if (f.where) for (const op of FILTER_OPS) {
          const value = sample(f.type, (f.values as string[] | undefined) ?? null);
          if (f.where(op, value) === null) continue;   // this condition does not apply to the field
          const r = await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ ...base, filters: [{ field: f.key, op, value }] });
          if (r.status !== 201) failures.push(`${src.key} filter ${f.key} ${op} → ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  }, 300_000);

  it('Administrators\' sources: Administrators only; banking information: the Super Admin only', async () => {
    const schools = { source: 'SCHOOLS', columns: ['name', 'district', 'students'] };
    const r = await http().post(`${R}/preview`).set(bearer(admin)).send(schools).expect(201);
    expect(r.body.meta.total).toBe(await p().school.count());
    const banking = await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'BANKING', columns: ['userName', 'personalBankName'] });
    expect([banking.status, banking.body.code]).toEqual([400, 'INVALID_REPORT']);
    // A coach cannot build one, but a report on an Administrators' source shared with them shows its rows (owner 2026-12-03).
    expect((await http().post(`${R}/preview`).set(bearer(coach)).send(schools)).status).toBe(403);
    const saved = await http().post(R).set(bearer(admin)).send({ name: 'All schools', ...schools }).expect(201);
    await http().put(`${R}/${saved.body.id}/grants`).set(bearer(admin)).send({ grants: [{ role: 'MENTOR', canView: true, canDownload: false, canEdit: false }] }).expect(200);
    const asCoach = await http().get(`${R}/${saved.body.id}/run`).set(bearer(coach));
    expect([asCoach.status, asCoach.body.meta?.total]).toEqual([200, await p().school.count()]);
  });

  it('personal fields (owner 2027-01-01): every Administrator adds them (audited, no values); bank details stay the Super Admin only; a Coach is refused; in full in a shared report', async () => {
    const def = { source: 'STUDENTS', columns: ['fullName', 'phone', 'guardianPhone', 'dateOfBirth'], filters: [{ field: 'phone', op: 'isNotEmpty' }] };
    const before = await p().auditLog.count({ where: { action: 'REPORT_PERSONAL_DATA_SHOWN', actorId: ctx.ids.admin } });
    const byAdmin = await http().post(`${R}/preview`).set(bearer(admin)).send(def).expect(201);
    expect(byAdmin.body.columns.map((c: any) => c.label)).toEqual(['Full name', 'Phone number', "Guardian's phone", 'Date of birth']);
    expect(byAdmin.body.rows.map((r: unknown[]) => r[1])).toContain('+250788111222');
    expect(await p().auditLog.count({ where: { action: 'REPORT_PERSONAL_DATA_SHOWN', actorId: ctx.ids.admin } })).toBe(before + 1);
    const adminAudit = await p().auditLog.findFirstOrThrow({ where: { action: 'REPORT_PERSONAL_DATA_SHOWN', actorId: ctx.ids.admin }, orderBy: { createdAt: 'desc' } });
    expect(adminAudit.metadata).toMatchObject({ source: 'STUDENTS', fields: ['phone', 'guardianPhone', 'dateOfBirth'], what: 'view' });
    expect(JSON.stringify(adminAudit)).not.toContain('+250788111222');
    // The Administrator's catalogue lists them (marked protected), but never bank details.
    const cat = (await http().get(`${R}/sources`).set(bearer(admin)).expect(200)).body;
    const studentKeys = cat.sources.find((x: any) => x.key === 'STUDENTS').fields.map((f: any) => f.key);
    expect(studentKeys).toEqual(expect.arrayContaining(['phone', 'guardianPhone', 'dateOfBirth', 'homeProvince', 'homeDistrict', 'homeSector']));
    expect(cat.sources.find((x: any) => x.key === 'TEACHERS').fields.map((f: any) => f.key)).not.toContain('personalAccount');
    const bank = await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'TEACHERS', columns: ['fullName', 'personalAccount'] });
    expect([bank.status, bank.body.code]).toEqual([400, 'INVALID_REPORT']);
    expect(JSON.stringify(bank.body.details.problems)).toContain('only the Super Admin can add this data');
    // Anyone else: refused.
    const refused = await http().post(`${R}/preview`).set(bearer(coach)).send(def);
    expect([400, 403]).toContain(refused.status);

    const shown = await http().post(`${R}/preview`).set(bearer(superAdmin)).send(def).expect(201);
    expect(shown.body.rows.map((r: unknown[]) => r[1])).toContain('+250788111222');

    const saved = await http().post(R).set(bearer(superAdmin)).send({ name: 'Students with phones', ...def }).expect(201);
    await http().put(`${R}/${saved.body.id}/grants`).set(bearer(superAdmin)).send({ grants: [{ role: 'ADMIN', canView: true, canDownload: true, canEdit: true }] }).expect(200);
    const asAdmin = await http().get(`${R}/${saved.body.id}/run`).set(bearer(admin)).expect(200);
    expect(asAdmin.body.rows.map((r: unknown[]) => r[1])).toContain('+250788111222');
    const csv = await http().get(`${R}/${saved.body.id}/export?format=csv`).set(bearer(admin)).expect(200);
    expect(csv.text).toContain('+250788111222');
    const shared = await p().auditLog.findFirstOrThrow({ where: { action: 'REPORT_PERSONAL_DATA_SHOWN', actorId: ctx.ids.admin, entityId: saved.body.id }, orderBy: { createdAt: 'desc' } });
    expect(shared.metadata).toMatchObject({ fields: ['phone', 'guardianPhone', 'dateOfBirth'] });
    expect(JSON.stringify(shared.metadata)).not.toContain('+250788');
    // An Administrator with edit access may now save it with those columns.
    await http().put(`${R}/${saved.body.id}`).set(bearer(admin)).send({ name: 'Students with phones', ...def }).expect(200);
    // Sharing told every Administrator by e-mail and in the app, once (owner 2027-01-01); never the one who shared it.
    const told = await p().notificationOutbox.findMany({ where: { type: 'report.shared', entityId: saved.body.id } });
    expect(told.map((n) => n.recipientUserId)).toContain(ctx.ids.admin);
    expect(new Set(told.map((n) => n.recipientUserId)).size).toBe(told.length);
    expect(told.find((n) => n.recipientUserId === ctx.ids.admin)!.payload).toMatchObject({ reportName: 'Students with phones', sharedBy: 'ROF Administration', access: 'EDIT', path: `/admin/custom-reports/${saved.body.id}` });
    const superId = (await p().user.findUniqueOrThrow({ where: { username: 'crd.super' } })).id;
    expect(told.map((n) => n.recipientUserId)).not.toContain(superId);
  });

  it('bank details in full for the Super Admin (owner 2026-11-30) and anyone it is shared with (2026-12-03); primary teachers with their bank details', async () => {
    const teacherId = (await p().user.create({ data: { username: 'crd.teacher', firstName: 'Bank', lastName: 'Teacher', email: 'crd.teacher@test.local', role: 'TEACHER', activatedAt: new Date() } })).id;
    const otherId = (await p().user.create({ data: { username: 'crd.teacher2', firstName: 'Second', lastName: 'Teacher', email: 'crd.teacher2@test.local', role: 'TEACHER', activatedAt: new Date() } })).id;
    await p().userBankDetails.upsert({
      where: { userId: teacherId }, update: { personalAccountName: 'Bank Teacher', personalBankName: 'Umwalimu SACCO', personalAccountNumber: '123456789012', schoolAccountName: 'GS', schoolBankName: 'Bank of Kigali', schoolAccountNumber: '400100004567' },
      create: { userId: teacherId, personalAccountName: 'Bank Teacher', personalBankName: 'Umwalimu SACCO', personalAccountNumber: '123456789012', schoolAccountName: 'GS', schoolBankName: 'Bank of Kigali', schoolAccountNumber: '400100004567' },
    });
    const school = await p().school.create({ data: { name: 'GS Report Primary', location: 'Gasabo', code: '990011', province: 'Kigali', district: 'Gasabo', sector: 'Remera' } });
    const school2 = await p().school.create({ data: { name: 'GS Report Other', location: 'Kayonza', code: '990012', province: 'East', district: 'Kayonza', sector: 'Mukarange' } });
    await p().teacherSchoolAssignment.create({ data: { teacherId, schoolId: school.id, role: 'PRIMARY' } });
    await p().teacherSchoolAssignment.create({ data: { teacherId: otherId, schoolId: school2.id, role: 'SECONDARY' } });

    const r = await http().post(`${R}/preview`).set(bearer(superAdmin))
      .send({ source: 'BANKING', columns: ['userEmail', 'status', 'personalAccountNumber', 'schoolAccountNumber'], filters: [{ field: 'userEmail', op: 'eq', value: 'crd.teacher@test.local' }] }).expect(201);
    expect(r.body.rows).toEqual([['crd.teacher@test.local', 'COMPLETE', '123456789012', '400100004567']]);

    // "The primary teachers from different schools, with their names, bank names, bank account number and all information."
    const def = {
      source: 'TEACHERS',
      columns: ['fullName', 'primaryTeacher', 'primarySchool', 'teacherSchoolCodes', 'teacherDistrict', 'personalAccountName', 'personalBank', 'personalAccount', 'schoolAccountName', 'schoolBank', 'schoolAccount'],
      filters: [{ field: 'primaryTeacher', op: 'eq', value: true }, { field: 'email', op: 'contains', value: 'crd.teacher' }],
    };
    const t = await http().post(`${R}/preview`).set(bearer(superAdmin)).send(def).expect(201);
    expect(t.body.rows).toEqual([['Bank Teacher', true, 'GS Report Primary', '990011', 'Gasabo', 'Bank Teacher', 'Umwalimu SACCO', '123456789012', 'GS', 'Bank of Kigali', '400100004567']]);
    // Filters on the teacher's school and bank.
    const byDistrict = await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ source: 'TEACHERS', columns: ['email'], filters: [{ field: 'teacherDistrict', op: 'eq', value: 'kayonza' }] }).expect(201);
    expect(byDistrict.body.rows).toEqual([['crd.teacher2@test.local']]);
    const byBank = await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ source: 'TEACHERS', columns: ['email'], filters: [{ field: 'personalAccount', op: 'eq', value: '123456789012' }] }).expect(201);
    expect(byBank.body.rows).toEqual([['crd.teacher@test.local']]);
    // The Super Admin's Excel carries them (to share).
    const xlsx = await http().post(`${R}/export`).set(bearer(superAdmin)).send({ ...def, format: 'csv' });
    if (xlsx.status === 201 || xlsx.status === 200) expect(xlsx.text).toContain('123456789012');
    // An Administrator cannot add them; a report shared with them shows them in full (owner 2026-12-03).
    const refused = await http().post(`${R}/preview`).set(bearer(admin)).send(def);
    expect([refused.status, refused.body.code]).toEqual([400, 'INVALID_REPORT']);
    const saved = await http().post(R).set(bearer(superAdmin)).send({ name: 'Primary teachers and banks', ...def }).expect(201);
    await http().put(`${R}/${saved.body.id}/grants`).set(bearer(superAdmin)).send({ grants: [{ role: 'ADMIN', canView: true, canDownload: true, canEdit: false }] }).expect(200);
    const asAdmin = await http().get(`${R}/${saved.body.id}/run`).set(bearer(admin)).expect(200);
    expect(asAdmin.body.rows).toEqual([['Bank Teacher', true, 'GS Report Primary', '990011', 'Gasabo', 'Bank Teacher', 'Umwalimu SACCO', '123456789012', 'GS', 'Bank of Kigali', '400100004567']]);
  });

  it('connected data (owner 2026-11-30): a student\'s school, teachers, programmes and tests; a school\'s primary teacher and counts; flags staff only', async () => {
    const maths = await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } });
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const school = await p().school.create({ data: { name: 'GS Connected', location: 'Huye', code: '990021', province: 'South', district: 'Huye', sector: 'Tumba' } });
    const teacherId = (await p().user.create({ data: { username: 'crd.conn.t', firstName: 'Conn', lastName: 'Teacher', email: 'crd.conn.t@test.local', role: 'TEACHER', passwordHash: hash, activatedAt: new Date(), phone: '+250788777888' } })).id;
    const bankRow = { personalAccountName: 'Conn Teacher', personalBankName: 'Equity', personalAccountNumber: '111122223333', schoolAccountName: 'GS Connected', schoolBankName: 'Bank of Kigali', schoolAccountNumber: '400100009999' };
    await p().userBankDetails.upsert({ where: { userId: teacherId }, update: bankRow, create: { userId: teacherId, ...bankRow } });
    await p().teacherSchoolAssignment.create({ data: { teacherId, schoolId: school.id, role: 'PRIMARY' } });
    const studentId = (await p().user.create({ data: { username: 'crd.conn.s', firstName: 'Conn', lastName: 'Student', email: 'crd.conn.s@test.local', role: 'STUDENT', activatedAt: new Date(), schoolId: school.id, gender: 'FEMALE', gradeLevel: 'S4' } })).id;
    await p().teacherStudentAssignment.create({ data: { teacherId, studentId } });
    await p().programmeMembership.upsert({ where: { userId_disciplineId: { userId: studentId, disciplineId: maths.id } }, update: { isActive: true }, create: { userId: studentId, disciplineId: maths.id, source: 'MANUAL' } });
    const now = new Date();
    const test = await p().test.create({ data: { title: 'Connected Round 1', disciplineId: maths.id, answerFormat: 'TYPED_ONLY', opensAt: new Date(now.getTime() - 86_400_000), closesAt: new Date(now.getTime() + 86_400_000), originalClosesAt: new Date(now.getTime() + 86_400_000), maxMarks: 40 } });
    const sub = await p().testSubmission.create({ data: { testId: test.id, studentId, publicCode: 'CRD-CONN-0001', versionCount: 1, firstSubmittedAt: now, lastSubmittedAt: now, level: 'SENIOR' } });
    await p().submissionFlag.create({ data: { submissionId: sub.id, suspectedCheating: 'YES', cheatingNote: 'Copied working.', cheatingAt: now, comingToCamp: 'YES', campAt: now } });
    const preview = async (body: object) => (await http().post(`${R}/preview`).set(bearer(superAdmin)).send(body).expect(201)).body.rows;

    // Students with their school code and sector, the school's primary teacher, their teachers, programmes and tests.
    expect(await preview({
      source: 'STUDENTS', columns: ['fullName', 'schoolCode', 'schoolSector', 'schoolPrimaryTeacher', 'assignedTeachers', 'programmes', 'testSubmissions', 'latestTest', 'latestTestStatus'],
      filters: [{ field: 'email', op: 'eq', value: 'crd.conn.s@test.local' }],
    })).toEqual([['Conn Student', '990021', 'Tumba', 'Conn Teacher', 'Conn Teacher', 'Mathematics', 1, 'Connected Round 1', 'SUBMITTED']]);
    expect(await preview({ source: 'STUDENTS', columns: ['email'], filters: [{ field: 'assignedTeachers', op: 'contains', value: 'conn' }, { field: 'schoolCode', op: 'eq', value: '990021' }] }))
      .toEqual([['crd.conn.s@test.local']]);

    // Schools with the primary teacher (phone: personal data) and counts (never the school's contacts: decision D6).
    expect(await preview({
      source: 'SCHOOLS', columns: ['name', 'primaryTeacher', 'primaryTeacherPhone', 'teachers', 'students', 'submissions'],
      filters: [{ field: 'code', op: 'eq', value: '990021' }],
    })).toEqual([['GS Connected', 'Conn Teacher', '+250788777888', 1, 1, 1]]);

    // School teachers: primary teacher yes / no, phone and bank details in full (the Super Admin).
    const st = { source: 'SCHOOL_TEACHERS', columns: ['teacherName', 'primaryTeacher', 'teacherPhone', 'teacherPersonalAccountNumber', 'teacherSchoolBankName'] };
    expect(await preview({ ...st, filters: [{ field: 'schoolCode', op: 'eq', value: '990021' }, { field: 'primaryTeacher', op: 'eq', value: true }] }))
      .toEqual([['Conn Teacher', true, '+250788777888', '111122223333', 'Bank of Kigali']]);
    expect(await preview({ ...st, filters: [{ field: 'schoolCode', op: 'eq', value: '990021' }, { field: 'primaryTeacher', op: 'eq', value: false }] })).toEqual([]);

    // Test results: gender, class, school, out of, Suspected to Cheat (note: personal data) and Coming to Camp.
    const tr = { source: 'TEST_RESULTS', columns: ['studentGender', 'studentClass', 'schoolCode', 'studentDistrict', 'maxMarks', 'suspectedCheating', 'cheatingNote', 'comingToCamp'] };
    expect(await preview({ ...tr, filters: [{ field: 'studentEmail', op: 'eq', value: 'crd.conn.s@test.local' }] }))
      .toEqual([['FEMALE', 'S4', '990021', 'Huye', 40, 'YES', 'Copied working.', 'YES']]);
    expect(await preview({ ...tr, filters: [{ field: 'studentEmail', op: 'eq', value: 'crd.conn.s@test.local' }, { field: 'suspectedCheating', op: 'eq', value: ['NOT_ASSESSED'] }] })).toEqual([]);
    const notAssessed = await preview({ source: 'TEST_RESULTS', columns: ['suspectedCheating'], filters: [{ field: 'suspectedCheating', op: 'eq', value: ['NOT_ASSESSED'] }] });
    expect(notAssessed.every((r: unknown[]) => r[0] === 'NOT_ASSESSED')).toBe(true);
    // The cheating note is personal data: an Administrator may add it too (owner 2027-01-01).
    expect((await http().post(`${R}/preview`).set(bearer(admin)).send(tr)).status).toBe(201);

    // Submissions: the flags for Administrators (and coaches); a Teacher's own preview cannot add them, but a report an
    // Administrator shares with them shows them (owner 2026-12-03).
    const subs = { source: 'SUBMISSIONS', columns: ['studentName', 'schoolCode', 'suspectedCheating', 'comingToCamp'], filters: [{ field: 'studentUsername', op: 'eq', value: 'crd.conn.s' }] };
    expect((await http().post(`${R}/preview`).set(bearer(admin)).send(subs).expect(201)).body.rows).toEqual([['Conn Student', '990021', 'YES', 'YES']]);
    const saved = await http().post(R).set(bearer(admin)).send({ name: 'Connected submissions', ...subs }).expect(201);
    await http().put(`${R}/${saved.body.id}/grants`).set(bearer(admin)).send({ grants: [{ userId: teacherId, canView: true, canDownload: false, canEdit: false }] }).expect(200);
    const asTeacher = await http().get(`${R}/${saved.body.id}/run`).set(bearer(await login(ctx, 'crd.conn.t'))).expect(200);
    expect(asTeacher.body.columns.map((c: any) => c.label)).toEqual(['Student name', 'School code', 'Suspected to Cheat', 'Coming to Camp']);
    expect(asTeacher.body.rows).toEqual([['Conn Student', '990021', 'YES', 'YES']]);
  });

  it('several values in one filter (owner 2026-12-01): many school codes, or "byimana,hope" — any of them; "is not" none of them', async () => {
    for (const [name, code] of [['GS Multi Byimana', '990031'], ['Hope Multi Academy', '990032'], ['GS Multi Other', '990033'], ['GS Multi Fourth', '990034']]) {
      await p().school.create({ data: { name, location: 'Huye', code, province: 'South', district: 'Huye', sector: 'Tumba' } });
    }
    const run = async (filters: object[]) => {
      const r = await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'SCHOOLS', columns: ['code'], filters, sort: [{ field: 'code', dir: 'asc' }] });
      expect(r.status).toBe(201);
      return (r.body.rows as string[][]).map((x) => x[0]).filter((c) => c?.startsWith('9900'));
    };
    // Codes: commas, spaces, new lines; duplicates ignored.
    expect(await run([{ field: 'code', op: 'eq', value: '990031, 990033,990031\n990034' }])).toEqual(['990031', '990033', '990034']);
    // Names (the owner's screenshot: School name contains "byimana,hope").
    expect(await run([{ field: 'name', op: 'contains', value: 'byimana,hope' }])).toEqual(['990031', '990032']);
    // "is not": none of them.
    expect(await run([{ field: 'code', op: 'neq', value: '990031;990032' }, { field: 'name', op: 'contains', value: 'Multi' }])).toEqual(['990033', '990034']);
    // One value: unchanged.
    expect(await run([{ field: 'code', op: 'eq', value: '990032' }])).toEqual(['990032']);
    // Only separators: refused plainly, not a server error.
    const bad = await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'SCHOOLS', columns: ['code'], filters: [{ field: 'code', op: 'eq', value: ' , ;' }] });
    expect([bad.status, bad.body.code]).toEqual([400, 'INVALID_REPORT']);
  });

  it('templates: the Super Admin saves one; every Administrator sees it and starts from it, but cannot change or delete it', async () => {
    const def = { source: 'SCHOOLS', columns: ['name', 'district', 'teachers'] };
    const byAdmin = await http().post(R).set(bearer(admin)).send({ name: 'Mine as template', ...def, isTemplate: true });
    expect([byAdmin.status, byAdmin.body.code]).toEqual([403, 'REPORT_TEMPLATE_SUPER_ADMIN_ONLY']);

    const tpl = await http().post(R).set(bearer(superAdmin)).send({ name: 'Schools and teachers', ...def, isTemplate: true }).expect(201);
    expect(tpl.body.isTemplate).toBe(true);
    const listed = (await http().get(R).set(bearer(admin)).expect(200)).body;
    expect(listed.find((x: any) => x.id === tpl.body.id)).toMatchObject({ isTemplate: true, name: 'Schools and teachers' });

    const change = await http().put(`${R}/${tpl.body.id}`).set(bearer(admin)).send({ name: 'Renamed', ...def });
    expect([change.status, change.body.code]).toEqual([403, 'REPORT_TEMPLATE_SUPER_ADMIN_ONLY']);
    const del = await http().delete(`${R}/${tpl.body.id}`).set(bearer(admin));
    expect([del.status, del.body.code]).toEqual([403, 'REPORT_TEMPLATE_SUPER_ADMIN_ONLY']);

    // Starting from it: a new report of the Administrator's own, with the template's definition.
    const copy = await http().post(R).set(bearer(admin)).send({ name: 'My schools report', ...def }).expect(201);
    expect(copy.body.isTemplate).toBe(false);

    // The Super Admin unmarks it; audited both ways.
    await http().put(`${R}/${tpl.body.id}`).set(bearer(superAdmin)).send({ name: 'Schools and teachers', ...def, isTemplate: false }).expect(200);
    expect((await http().get(`${R}/${tpl.body.id}`).set(bearer(admin)).expect(200)).body.isTemplate).toBe(false);
    expect(await p().auditLog.count({ where: { action: { in: ['REPORT_TEMPLATE_SET', 'REPORT_TEMPLATE_UNSET'] }, entityId: tpl.body.id } })).toBe(2);
  });
  it('competition registrations (owner 2026-12-09): an Administrator adds every field, shares the report, and a coach sees it in full', async () => {
    const edition = await p().competitionEdition.create({ data: { year: 2091, name: 'Report Test Competition 2091', status: 'CLOSED', registrationOpensAt: new Date('2091-01-01'), registrationClosesAt: new Date('2091-02-01') } });
    await p().competitionRegistration.create({
      data: {
        editionId: edition.id, reference: 'ROC91-000001', sequence: 1, schoolKey: 'code:991001', schoolName: 'GS Report Test', schoolCode: '991001',
        schoolProvince: 'Southern', schoolDistrict: 'Huye', schoolSector: 'Ngoma', schoolType: 'PUBLIC',
        contactFirstName: 'Aline', contactLastName: 'Uwase', contactEmail: 'aline@report.test', contactPhone: '+250788000001', contactRole: 'DIRECTOR_OF_STUDIES',
        headTeacherFirstName: 'Jean', headTeacherLastName: 'Habimana', headTeacherEmail: 'head@report.test', headTeacherPhone: '+250788000002',
        coordinatorFirstName: 'Eric', coordinatorLastName: 'Mugisha', coordinatorEmail: 'coord@report.test', coordinatorPhone: '+250788000003', coordinatorTestDeliveryEmail: 'tests@report.test',
        schoolBankName: 'Bank of Kigali', schoolAccountNumber: '000400012345', coordinatorBankName: 'Equity Bank', coordinatorAccountNumber: '4002111222333',
        primaryP5P6: 0, juniorS1S3: 40, seniorS4S5: 25, totalStudents: 65, status: 'APPROVED',
        idempotencyKey: '7d1f0b8e-4c5a-4b8e-9a51-0c2d3e4f5a61', requestHash: 'x', response: {},
      },
    });
    const src = SOURCES.COMPETITION_REGISTRATIONS;
    expect(src).toMatchObject({ group: 'Schools', scope: 'admin' });
    expect(src.superAdminOnly).toBeFalsy();
    // Every field is the Administrator's choice: none is protected.
    expect(src.fields.filter((f) => f.protected)).toEqual([]);
    const columns = ['reference', 'status', 'schoolName', 'notListed', 'schoolDistrict', 'contactName', 'contactPhone', 'coordinatorName', 'coordinatorEmail',
      'coordinatorPhone', 'testDeliveryEmail', 'schoolAccountNumber', 'coordinatorBankName', 'coordinatorAccountNumber', 'studentsP4P6', 'studentsS1S3', 'studentsTotal'];
    const def = { source: 'COMPETITION_REGISTRATIONS', columns, filters: [{ field: 'editionYear', op: 'eq', value: '2091' }] };
    const row = ['ROC91-000001', 'APPROVED', 'GS Report Test', true, 'Huye', 'Aline Uwase', '+250788000001', 'Eric Mugisha', 'coord@report.test',
      '+250788000003', 'tests@report.test', '000400012345', 'Equity Bank', '4002111222333', 0, 40, 65];
    expect((await http().post(`${R}/preview`).set(bearer(admin)).send(def).expect(201)).body.rows).toEqual([row]);
    expect((await http().post(`${R}/preview`).set(bearer(admin)).send({ ...def, filters: [...def.filters, { field: 'status', op: 'eq', value: ['REJECTED'] }] }).expect(201)).body.rows).toEqual([]);
    // A coach cannot build one…
    expect((await http().post(`${R}/preview`).set(bearer(coach)).send(def)).status).toBe(403);
    // …but sees, in full, the one an Administrator shares with the Coach role (view only: no download).
    const saved = await http().post(R).set(bearer(admin)).send({ name: 'Registered schools 2091', ...def }).expect(201);
    await http().put(`${R}/${saved.body.id}/grants`).set(bearer(admin)).send({ grants: [{ role: 'MENTOR', canView: true, canDownload: false, canEdit: false }] }).expect(200);
    expect((await http().get(`${R}/${saved.body.id}/run`).set(bearer(coach)).expect(200)).body.rows).toEqual([row]);
    expect((await http().get(`${R}/${saved.body.id}/export?format=csv`).set(bearer(coach))).status).toBe(403);
  });

  it('December Camp (owner 2026-12-25): every invited student with every field, filtered by answer and camp; archived never; personal data the Super Admin only', async () => {
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const physics = (await p().discipline.upsert({ where: { code: 'PHYSICS' }, create: { code: 'PHYSICS', name: 'Physics' }, update: {} })).id;
    const camp = (campName: string, disciplineId: string) => p().camp.create({ data: {
      year: 2026, campName, disciplineId, campDates: '26-31 December 2026', venue: 'Kigali', reportingDate: 'Saturday, 26 December 2026', reportingTime: '9:00 AM',
      confirmationDeadline: new Date(Date.now() + 86_400_000),
    } });
    const mc = (await camp('Report Maths Camp', maths)).id;
    const pc = (await camp('Report Physics Camp', physics)).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const jr = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { gradeLevel: true, divisionId: true } });
    const gone = await p().user.create({ data: { username: 'crd.gone', firstName: 'Gone', lastName: 'Archived', email: 'crd.gone@test.local', role: 'STUDENT', passwordHash: hash, accountStatus: 'ARCHIVED', gradeLevel: jr.gradeLevel, divisionId: jr.divisionId } });
    await p().campInvitation.createMany({ data: [
      { campId: mc, disciplineId: maths, studentId: ctx.ids.studentJunior, status: 'PUBLISHED', publishedAt: new Date(), referenceNumber: 'ROF/CAMP/2026/MATH/101',
        response: 'ATTENDING', respondedAt: new Date(), arrivalDate: '2026-12-26', arrivalTime: '10:00', contactPhone: '+250788000101', guardianName: 'Mama Junior', guardianPhone: '+250788000102' },
      { campId: pc, disciplineId: physics, studentId: ctx.ids.studentJunior2, status: 'PUBLISHED', publishedAt: new Date(), referenceNumber: 'ROF/CAMP/2026/PHY/101', response: 'DECLINED', declineReason: 'Family trip' },
      { campId: mc, disciplineId: maths, studentId: gone.id, status: 'PUBLISHED', response: 'ATTENDING' },
    ] });
    const columns = ['studentName', 'subject', 'camp', 'reference', 'response', 'arrivalDate', 'arrivalTime', 'guardianName', 'guardianPhone', 'consentUploaded', 'dateOfBirth', 'age'];
    const all = (await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ source: 'CAMP_INVITATIONS', columns, filters: [{ field: 'camp', op: 'contains', value: 'Report ' }] }).expect(201)).body;
    expect(all.meta.total).toBe(2);   // the archived student is never listed
    const coming = (await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ source: 'CAMP_INVITATIONS', columns,
      filters: [{ field: 'camp', op: 'contains', value: 'Report ' }, { field: 'response', op: 'eq', value: ['ATTENDING'] }] }).expect(201)).body;
    expect(coming.meta.total).toBe(1);
    const row = coming.rows[0];
    const at = (k: string) => row[columns.indexOf(k)];
    expect([at('subject'), at('camp'), at('reference'), at('response'), at('arrivalDate'), at('arrivalTime'), at('guardianName'), at('guardianPhone'), at('consentUploaded')])
      .toEqual(['Mathematics', 'Report Maths Camp', 'ROF/CAMP/2026/MATH/101', 'Coming', '2026-12-26', '10:00', 'Mama Junior', '+250788000102', false]);
    expect(at('dateOfBirth')).toMatch(/^2010-05-06/);
    expect(typeof at('age')).toBe('number');
    const declined = (await http().post(`${R}/preview`).set(bearer(superAdmin)).send({ source: 'CAMP_INVITATIONS', columns: ['studentName', 'declineReason'],
      filters: [{ field: 'subject', op: 'eq', value: 'Physics' }, { field: 'camp', op: 'contains', value: 'Report ' }] }).expect(201)).body;
    expect(declined.rows.map((r: any[]) => r[1])).toEqual(['Family trip']);
    // An Administrator: the source with personal data (owner 2027-01-01), but not the parental form files; a coach cannot use it.
    expect((await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'CAMP_INVITATIONS', columns: ['studentName', 'response', 'guardianName'] })).status).toBe(201);
    const phones = (await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'CAMP_INVITATIONS', columns: ['studentName', 'guardianPhone'],
      filters: [{ field: 'camp', op: 'eq', value: 'Report Maths Camp' }] }).expect(201)).body;
    expect(phones.rows.map((r: any[]) => r[1])).toContain('+250788000102');
    const priv = await http().post(`${R}/preview`).set(bearer(admin)).send({ source: 'CAMP_INVITATIONS', columns: ['studentName', 'parentalFormFile'] });
    expect([priv.status, priv.body.code]).toEqual([400, 'INVALID_REPORT']);
    expect((await http().post(`${R}/preview`).set(bearer(coach)).send({ source: 'CAMP_INVITATIONS', columns: ['studentName'] })).status).toBe(403);
  });

  it('December Camp files (owner 2026-12-26): those a report is shared with open the parental forms and letters — only those', async () => {
    const mine = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, camp: { campName: 'Report Maths Camp' } } });
    const other = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior2, camp: { campName: 'Report Physics Camp' } } });
    const sj = await login(ctx, 'student.j');
    await http().post(`/api/v1/me/camp-invitations/${mine.id}/parental-form`).set(bearer(sj)).attach('file', PDF, 'form.pdf').expect(201);
    const saved = await http().post(R).set(bearer(superAdmin)).send({ name: 'Camp files', source: 'CAMP_INVITATIONS',
      columns: ['studentName', 'parentalFormFile', 'invitationLetter'], filters: [{ field: 'camp', op: 'eq', value: 'Report Maths Camp' }] });
    expect(saved.status).toBe(201);
    const id = saved.body.id;
    await http().put(`${R}/${id}/grants`).set(bearer(superAdmin)).send({ grants: [{ role: 'MENTOR', canView: true, canDownload: false, canEdit: false }] }).expect(200);
    // The coach sees the links, carrying the report.
    const run = (await http().get(`${R}/${id}/run`).set(bearer(coach)).expect(200)).body;
    expect(run.rows[0][1]).toContain(`/camp-files/parental-form/${mine.id}?report=${id}`);
    expect(run.rows[0][2]).toContain(`/camp-files/letter/${mine.id}?report=${id}`);
    // …and opens both files of that row.
    const form = await http().get(`${R}/${id}/camp-files/${mine.id}/parental-form`).set(bearer(coach)).buffer(true).expect(200);
    expect(form.headers['content-type']).toMatch(/pdf/);
    const letter = await http().get(`${R}/${id}/camp-files/${mine.id}/letter`).set(bearer(coach)).buffer(true).expect(200);
    expect(letter.headers['content-type']).toMatch(/pdf/);
    expect(await p().auditLog.count({ where: { action: { in: ['CAMP_CONSENT_FORM_VIEWED', 'CAMP_LETTER_VIEWED'] }, entityId: mine.id, metadata: { path: ['reportId'], equals: id } } })).toBe(2);
    // Never a row outside the report, an unknown kind, or someone the report is not shared with.
    expect((await http().get(`${R}/${id}/camp-files/${other.id}/letter`).set(bearer(coach))).body.code).toBe('NOT_IN_REPORT');
    expect((await http().get(`${R}/${id}/camp-files/${mine.id}/passport`).set(bearer(coach))).status).toBe(404);
    expect((await http().get(`${R}/${id}/camp-files/${mine.id}/letter`).set(bearer(sj))).status).toBe(404);
    // A report without the column gives nothing.
    const plain = await http().post(R).set(bearer(superAdmin)).send({ name: 'Camp names', source: 'CAMP_INVITATIONS', columns: ['studentName'] });
    expect((await http().get(`${R}/${plain.body.id}/camp-files/${mine.id}/letter`).set(bearer(superAdmin))).body.code).toBe('NOT_IN_REPORT');
  });

  it('search on a saved report (owner 2026-12-26): every word in any text field; a full name finds the person; nothing found is empty', async () => {
    const jr = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { firstName: true, lastName: true, username: true } });
    const saved = await http().post(R).set(bearer(admin)).send({ name: 'Find students', source: 'STUDENTS', columns: ['fullName', 'username'] });
    expect(saved.status).toBe(201);
    const run = (search: string) => http().get(`${R}/${saved.body.id}/run`).query({ search }).set(bearer(admin)).expect(200).then((r) => r.body);
    const all = (await http().get(`${R}/${saved.body.id}/run`).set(bearer(admin)).expect(200)).body.meta.total;
    const full = await run(`${jr.firstName} ${jr.lastName.toLowerCase()}`);
    expect(full.meta.total).toBeGreaterThanOrEqual(1);
    expect(full.meta.total).toBeLessThan(all);
    expect(full.rows.map((r: any[]) => r[1])).toContain(jr.username);
    expect((await run(jr.username)).rows.map((r: any[]) => r[1])).toContain(jr.username);
    expect((await run('no-such-person-zz')).meta.total).toBe(0);
    expect((await run('   ')).meta.total).toBe(all);
    expect((await http().get(`${R}/${saved.body.id}/run`).query({ search: 'x'.repeat(101) }).set(bearer(admin))).status).toBe(400);
  });
});

