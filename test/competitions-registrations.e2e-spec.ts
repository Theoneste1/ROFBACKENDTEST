/**
 * Competitions (owner 2026-12-08), school registration, end to end. No real e-mail: confirmations are only queued.
 *
 *  - Public: the current edition and its notice, the bank list, a directory school's facts, the check (status and date
 *    only, never a reference or personal data; rate-limited), the form (422 field problems keyed by path).
 *  - One registration per school per edition (database unique; concurrent submissions; a second edition is separate).
 *  - Idempotency-Key: a retry replays the stored answer; the key with another body is refused.
 *  - Staff: list, search, filters, statistics, detail (masked for view-only holders), status history, corrections,
 *    linking a not-listed school, export (CSV and Excel), editions; the permission matrix for every role.
 */
import { randomUUID } from 'crypto';

import { bearer, createTestApp, login, type TestContext } from './helpers.js';

const P = '/api/v1/competitions';
const A = '/api/v1/admin/competitions';

describe('Competitions: school registration (e2e)', () => {
  let ctx: TestContext;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const tokens: Record<string, string> = {};
  let edition: string, edition2: string, futureEdition: string, closedEdition: string, draftEdition: string;
  let gasabo: string, huye: string, primaryOnly: string, other: string, inactive: string;

  const days = (d: number) => new Date(Date.now() + d * 86_400_000);
  const form = (over: Record<string, unknown> = {}) => ({
    editionId: edition,
    contact: { firstName: 'Jean', lastName: 'Uwase', email: 'jean.contact@example.rw', phone: '0788123456', role: 'TEACHER' },
    school: { schoolId: gasabo },
    schoolType: 'PUBLIC',
    headTeacher: { firstName: 'Marie', lastName: 'Mukamana', email: 'head@example.rw', phone: '0788000111' },
    coordinator: { firstName: 'Eric', lastName: 'Habimana', email: 'coord@example.rw', phone: '+250722000222', testDeliveryEmail: 'tests@example.rw' },
    studentCounts: { primaryP5P6: 0, juniorS1S3: 20, seniorS4S5: 10 },
    ...over,
  });
  const submit = (body: unknown, key: string | null = randomUUID()) => {
    const r = http().post(`${P}/registrations`);
    if (key) r.set('Idempotency-Key', key);
    return r.send(body as object);
  };
  const as = (who: string) => bearer(tokens[who]);

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.TEACHERS_ENABLED = 'true';
    ctx = await createTestApp();
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    for (const [username, role] of [['co.sa', 'SUPER_ADMIN'], ['co.hc', 'HEAD_COACH'], ['co.rof', 'ROF_STAFF'], ['co.teacher', 'TEACHER']] as const) {
      await p().user.create({ data: { username, firstName: 'Co', lastName: role, email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } });
    }
    for (const [who, username] of [['SUPER_ADMIN', 'co.sa'], ['ADMIN', 'admin'], ['HEAD_COACH', 'co.hc'], ['ROF_STAFF', 'co.rof'], ['MENTOR', 'mentor.j'], ['TEACHER', 'co.teacher'], ['STUDENT', 'student.j']]) {
      tokens[who] = await login(ctx, username);
    }
    const school = (code: string, name: string, province: string, district: string, sector: string, extra: object = {}) =>
      p().school.create({ data: { code, name, location: district, province, district, sector, ownership: 'PUBLIC', source: 'OFFICIAL_LIST', ...extra } });
    gasabo = (await school('110101', 'GS Remera', 'Kigali City', 'Gasabo', 'Remera')).id;
    huye = (await school('220202', 'GS Huye', 'Southern Province', 'Huye', 'Ngoma', { ownership: 'PRIVATE' })).id;
    primaryOnly = (await school('330303', 'EP Musanze', 'Northern Province', 'Musanze', 'Muhoza')).id;
    other = (await school('440404', 'GS Kicukiro', 'Kigali City', 'Kicukiro', 'Niboye')).id;
    inactive = (await school('550505', 'Closed School', 'Kigali City', 'Gasabo', 'Kimironko', { isActive: false })).id;
    await p().schoolEducationLevel.createMany({ data: [
      { schoolId: gasabo, levelCode: 'OL' }, { schoolId: gasabo, levelCode: 'AL' }, { schoolId: primaryOnly, levelCode: 'PR' },
    ] });
    const ed = (year: number, status: string, opens: Date, closes: Date) =>
      p().competitionEdition.create({ data: { year, name: `Rwanda Olympiad Competition ${year}`, status: status as never, registrationOpensAt: opens, registrationClosesAt: closes } });
    edition = (await ed(2027, 'OPEN', days(-5), days(30))).id;
    // At most one OPEN edition (partial unique index): 2028 and 2029 are opened in turn by the tests that need them.
    edition2 = (await ed(2028, 'CLOSED', days(-5), days(30))).id;
    futureEdition = (await ed(2029, 'CLOSED', days(5), days(30))).id;
    closedEdition = (await ed(2026, 'CLOSED', days(-60), days(-30))).id;
    draftEdition = (await ed(2030, 'DRAFT', days(-5), days(30))).id;
  }, 120_000);
  /** Makes `id` the one OPEN edition (closing the others first, as the partial unique index requires). */
  const openOnly = async (id: string) => {
    await p().competitionEdition.updateMany({ where: { status: 'OPEN' }, data: { status: 'CLOSED' } });
    await p().competitionEdition.update({ where: { id }, data: { status: 'OPEN' } });
  };
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED;
    delete process.env.TEACHERS_ENABLED;
    process.env.THROTTLE_DISABLED = 'true';
    await ctx?.app.close();
  });

  // ── Public ─────────────────────────────────────────────────────────────────

  it('the current edition (the one OPEN), the bank list and a school\'s facts', async () => {
    const cur = (await http().get(`${P}/editions/current`).expect(200)).body;
    expect(cur.edition).toMatchObject({ id: edition, year: 2027, status: 'OPEN', registrationState: 'OPEN', message: null });
    const banks = (await http().get(`${P}/banks`).expect(200)).body.banks;
    expect(banks).toEqual(expect.arrayContaining([
      { name: 'Umwalimu SACCO', minDigits: 12, maxDigits: 12, instruction: expect.stringMatching(/12 digits/) },
      { name: 'Bank of Kigali Plc', minDigits: null, maxDigits: null, instruction: expect.any(String) },
    ]));
    expect(banks).toHaveLength(12);
    const facts = (await http().get(`${P}/schools/${gasabo}/facts`).expect(200)).body;
    expect(facts).toEqual({ id: gasabo, name: 'GS Remera', code: '110101', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', ownership: 'PUBLIC', levels: ['AL', 'OL'], primaryTeacher: null });
    expect((await http().get(`${P}/schools/${inactive}/facts`).expect(404)).body.code).toBe('SCHOOL_NOT_FOUND');
  });

  it('a valid registration: 201 with the reference; the directory school\'s own values; e-mails queued; audited without personal data', async () => {
    // Owner 2026-12-08: the e-mail gives the competition day, the tests 2 days before, the information and the resource links.
    await p().competitionEdition.update({ where: { id: edition }, data: { competitionDate: new Date('2027-03-14T08:00:00Z'), schoolInformation: 'Venue: your school.' } });
    const body = form({ school: { schoolId: gasabo }, schoolBank: { bankName: 'Umwalimu SACCO', accountNumber: '1234 5678 9012' } });
    const res = await submit(body).expect(201);
    expect(res.body).toEqual({
      registration: { id: expect.any(String), reference: 'ROC27-000001', status: 'SUBMITTED', schoolName: 'GS Remera', editionName: 'Rwanda Olympiad Competition 2027', submittedAt: expect.any(String) },
      replayed: false,
    });
    const row = await p().competitionRegistration.findUniqueOrThrow({ where: { id: res.body.registration.id } });
    expect(row).toMatchObject({ schoolKey: `id:${gasabo}`, schoolDistrict: 'Gasabo', contactPhone: '+250788123456', schoolAccountNumber: '123456789012', totalStudents: 30 });
    const mails = await p().emailDelivery.findMany({ where: { recipientEmail: { in: ['jean.contact@example.rw', 'coord@example.rw'] }, subject: { contains: 'Registration received' } } });
    expect(mails.map((m) => m.recipientEmail).sort()).toEqual(['coord@example.rw', 'jean.contact@example.rw']);
    for (const m of mails) {
      expect(m.body).toContain('ROC27-000001');
      expect(m.body).toContain('GS Remera');
      expect(m.body).not.toContain('123456789012');
      expect(m.body).toContain('Competition date: 14 March 2027.');
      expect(m.body).toContain('2 days before the competition, on 12 March 2027.');
      expect(m.body).toContain('Venue: your school.');
      expect(m.body).toContain('Please share them with your students:');
      for (const slug of ['primary', 'juniors', 'seniors']) expect(m.body).toContain(`http://localhost:5173/competitions/resources/${slug}`);
      expect(m.body).not.toContain('Test papers will be sent to');
      expect(m.html).toContain('href="http://localhost:5173/competitions/resources/primary"');   // the button
      expect(m.html).toContain('Open the competition resources');
    }
    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'COMPETITION_REGISTRATION_SUBMITTED' } });
    expect(audit.metadata).toEqual({ reference: 'ROC27-000001', editionId: edition, schoolId: gasabo, notListed: false });
  });

  it('the same school again in the same edition: 409 ALREADY_REGISTERED with the date only (no reference)', async () => {
    const res = await submit(form()).expect(409);
    expect(res.body.code).toBe('ALREADY_REGISTERED');
    expect(res.body.details).toEqual({ submittedAt: expect.any(String) });
    expect(JSON.stringify(res.body)).not.toContain('ROC27');
  });

  it('the same school in ANOTHER edition is a separate registration; the database refuses a duplicate (editionId, schoolKey)', async () => {
    await openOnly(edition2);
    try {
      await submit(form({ editionId: edition2 })).expect(201);
    } finally {
      await openOnly(edition);
    }
    expect(await p().competitionRegistration.count({ where: { schoolId: gasabo } })).toBe(2);
    const copy = await p().competitionRegistration.findFirstOrThrow({ where: { editionId: edition2 } });
    const { id: _id, reference: _r, idempotencyKey: _k, sequence: _s, createdAt: _c, updatedAt: _u, response, ...rest } = copy;
    await expect(p().competitionRegistration.create({
      data: { ...rest, response: response as object, reference: 'ROC28-999999', sequence: 999_999, idempotencyKey: randomUUID() },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('concurrent submissions for one school with different keys: exactly one is created', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => submit(form({ school: { schoolId: huye }, schoolType: 'PRIVATE' }))));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.code).toBe('ALREADY_REGISTERED');
    expect(await p().competitionRegistration.count({ where: { editionId: edition, schoolId: huye } })).toBe(1);
  });

  it('Idempotency-Key: required; a retry replays (200, replayed: true, same reference); another body with it is 409', async () => {
    expect((await submit(form({ school: { schoolId: other } }), null).expect(400)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await submit(form({ school: { schoolId: other } }), 'not-a-uuid').expect(400)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const key = randomUUID();
    const body = form({ school: { schoolId: other } });
    const first = await submit(body, key).expect(201);
    const again = await submit(body, key).expect(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.registration).toEqual(first.body.registration);
    expect((await submit({ ...body, comments: 'changed' }, key).expect(409)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await p().competitionRegistration.count({ where: { schoolId: other } })).toBe(1);
  });

  it('field problems: 422 keyed by path (missing fields, names with digits, e-mails, phones, codes, counts, unknown fields)', async () => {
    const bad = async (body: unknown) => {
      const r = await submit(body).expect(422);
      expect(r.body.code).toBe('VALIDATION_FAILED');
      return r.body.errors as Record<string, string>;
    };
    const missing = await bad({ editionId: edition });
    expect(Object.keys(missing)).toEqual(expect.arrayContaining(['contact', 'school', 'schoolType', 'headTeacher', 'coordinator', 'studentCounts']));
    const errors = await bad(form({
      contact: { firstName: 'Jean2', lastName: '', email: 'nope', phone: '12345', role: 'TEACHER' },
      headTeacher: { firstName: 'Marie', lastName: 'M', email: 'head@example', phone: '0788000111' },
      extra: true,
    }));
    expect(errors).toMatchObject({
      'contact.firstName': 'Use letters only (no numbers or symbols).', 'contact.lastName': 'Enter a last name.',
      'contact.email': expect.any(String), 'contact.phone': 'Enter a Rwanda number like 0788123456, or an international number starting with +.',
      'headTeacher.email': expect.any(String), extra: expect.any(String),
    });
    expect(await bad(form({ studentCounts: { primaryP5P6: 0, juniorS1S3: 0, seniorS4S5: 0 } }))).toEqual({ studentCounts: 'Enter at least one student.' });
    expect(Object.keys(await bad(form({ studentCounts: { primaryP5P6: -1, juniorS1S3: 2.5, seniorS4S5: 5001 } })))).toEqual(['studentCounts.primaryP5P6', 'studentCounts.juniorS1S3', 'studentCounts.seniorS4S5']);
    expect(await bad(form({ school: { notListed: { name: 'New School', code: '12AB56', province: 'Kigali City', district: 'Gasabo', sector: 'Remera' } } })))
      .toEqual({ 'school.notListed.code': 'A school code has exactly 6 digits.' });
    expect(Object.keys(await bad(form({ school: { schoolId: inactive } })))).toEqual(['school.schoolId']);
    expect(await bad(form({ school: { notListed: { name: 'New School', code: '999999', province: 'Kigali City', district: 'Gasabo', sector: 'Nowhere' } } })))
      .toEqual({ 'school.notListed.sector': expect.any(String) });
  });

  it('banks: a bank not in the list, an account number against the bank\'s rule, one field without the other', async () => {
    const errs = async (over: object) => (await submit(form({ school: { schoolId: primaryOnly }, ...over })).expect(422)).body.errors;
    expect(await errs({ schoolBank: { bankName: 'Imaginary Bank', accountNumber: '123456' } })).toEqual({ 'schoolBank.bankName': 'Choose a bank from the list.' });
    expect(await errs({ coordinatorBank: { bankName: 'Umwalimu SACCO', accountNumber: '12345' } })).toEqual({ 'coordinatorBank.accountNumber': 'Umwalimu SACCO account numbers must contain exactly 12 digits.' });
    expect(await errs({ schoolBank: { bankName: 'Bank of Kigali Plc', accountNumber: '' } })).toEqual({ 'schoolBank.accountNumber': 'Give both the bank and the account number, or neither.' });
  });

  it('a not-listed school whose code is in the directory: 422 SCHOOL_IN_DIRECTORY naming the school', async () => {
    const res = await submit(form({ school: { notListed: { name: 'Copy', code: '330303', province: 'Kigali City', district: 'Gasabo', sector: 'Remera' } } })).expect(422);
    expect(res.body.code).toBe('SCHOOL_IN_DIRECTORY');
    expect(res.body.message).toBe('This code belongs to EP Musanze in Musanze. Choose it from the list instead.');
    expect(res.body.errors).toEqual({ 'school.notListed.code': res.body.message });
  });

  it('a not-listed school is registered (flag SCHOOL_NOT_LISTED); counts at levels the directory does not list are accepted, unflagged', async () => {
    const nl = await submit(form({
      school: { notListed: { name: 'Lycee Nouveau', code: '987654', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', cell: 'Rukiri' } },
      contact: { firstName: 'Anne', lastName: 'Other', email: 'anne@example.rw', phone: '0788999000', role: 'OTHER', roleOther: 'Bursar' },
    })).expect(201);
    expect(nl.body.registration.schoolName).toBe('Lycee Nouveau');
    await submit(form({ school: { schoolId: primaryOnly }, studentCounts: { primaryP5P6: 10, juniorS1S3: 5, seniorS4S5: 0 } })).expect(201);
    const list = (await http().get(`${A}/registrations`).set(as('ADMIN')).query({ editionId: edition, flag: 'LEVEL_MISMATCH' }).expect(200)).body;
    expect(list.data.map((r: any) => r.school.name)).toEqual(['EP Musanze']);
    expect(list.data[0].flags).not.toContain('LEVEL_MISMATCH');   // owner 2026-12-08: no level flag (the directory may be incomplete)
    const nlist = (await http().get(`${A}/registrations`).set(as('ADMIN')).query({ editionId: edition, flag: 'SCHOOL_NOT_LISTED' }).expect(200)).body;
    expect(nlist.data).toHaveLength(1);
    expect(nlist.data[0]).toMatchObject({ notListed: true, school: { id: null, code: '987654' }, flags: ['SCHOOL_NOT_LISTED'] });
  });

  it('"Use our records": the facts show the primary teacher MASKED; the server fills the coordinator from the account', async () => {
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const sch = (code: string, name: string) => p().school.create({ data: { code, name, location: 'Gasabo', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', ownership: 'PUBLIC', source: 'OFFICIAL_LIST' } });
    const withTeacher = (await sch('660606', 'GS Records')).id;
    const noPhone = (await sch('660707', 'GS No Phone')).id;
    const noTeacher = (await sch('660808', 'GS No Teacher')).id;
    const teacher = async (username: string, phone: string | null, schoolId: string, role: 'PRIMARY' | 'SECONDARY') => {
      const u = await p().user.create({ data: { username, firstName: 'Clarisse', lastName: 'Ingabire', email: `${username}@school.rw`, phone, role: 'TEACHER', passwordHash: hash, activatedAt: new Date() } });
      await p().teacherSchoolAssignment.create({ data: { teacherId: u.id, schoolId, role, isActive: true } });
      return u.id;
    };
    const primary = await teacher('rec.primary', '+250788445566', withTeacher, 'PRIMARY');
    await teacher('rec.secondary', '+250788999000', withTeacher, 'SECONDARY');
    await teacher('rec.nophone', null, noPhone, 'PRIMARY');

    // The public facts: a masked summary only — never the full name, e-mail or phone.
    const facts = (await http().get(`${P}/schools/${withTeacher}/facts`).expect(200)).body;
    expect(facts.primaryTeacher).toEqual({ name: 'C. Ingabire', email: 'r***y@school.rw', phone: '+250••••••566', hasPhone: true });
    const text = JSON.stringify(facts);
    for (const v of ['rec.primary@school.rw', '788445566', 'Clarisse', '788999000']) expect(text).not.toContain(v);
    expect((await http().get(`${P}/schools/${noTeacher}/facts`).expect(200)).body.primaryTeacher).toBeNull();
    expect((await http().get(`${P}/schools/${noPhone}/facts`).expect(200)).body.primaryTeacher).toMatchObject({ phone: null, hasPhone: false });

    await openOnly(edition2);
    try {
      const rec = (schoolId: string, coordinator: object) => submit(form({ editionId: edition2, school: { schoolId }, coordinator }));
      const ok = (await rec(withTeacher, { useSchoolRecord: true }).expect(201)).body.registration;
      const row = await p().competitionRegistration.findUniqueOrThrow({ where: { id: ok.id } });
      expect(row).toMatchObject({
        coordinatorUserId: primary, coordinatorFirstName: 'Clarisse', coordinatorLastName: 'Ingabire', coordinatorEmail: 'rec.primary@school.rw',
        coordinatorPhone: '+250788445566', coordinatorTestDeliveryEmail: 'rec.primary@school.rw',
      });
      const detail = (await http().get(`${A}/registrations/${ok.id}`).set(as('ADMIN')).expect(200)).body;
      expect(detail.coordinator).toMatchObject({ firstName: 'Clarisse', email: 'rec.primary@school.rw', fromLmsAccount: true });
      // No primary teacher; a not-listed school; an account without a phone (then a typed phone is used).
      expect((await rec(noTeacher, { useSchoolRecord: true }).expect(422)).body.errors).toEqual({ 'coordinator.useSchoolRecord': expect.stringMatching(/no primary teacher/) });
      const nl = form({ editionId: edition2, school: { notListed: { name: 'Lycee Records', code: '660909', province: 'Kigali City', district: 'Gasabo', sector: 'Remera' } }, coordinator: { useSchoolRecord: true } });
      expect((await submit(nl).expect(422)).body.errors).toEqual({ 'coordinator.useSchoolRecord': expect.stringMatching(/chosen from the list/) });
      expect((await rec(noPhone, { useSchoolRecord: true }).expect(422)).body.errors).toEqual({ 'coordinator.phone': expect.stringMatching(/no phone/) });
      const typed = (await rec(noPhone, { useSchoolRecord: true, phone: '0733111222', testDeliveryEmail: 'exams@school.rw' }).expect(201)).body.registration;
      expect(await p().competitionRegistration.findUniqueOrThrow({ where: { id: typed.id } })).toMatchObject({ coordinatorPhone: '+250733111222', coordinatorTestDeliveryEmail: 'exams@school.rw' });
      // Typed details stay typed (no account link); a correction by hand removes the link.
      const corr = await http().patch(`${A}/registrations/${ok.id}`).set(as('ADMIN')).send({ reason: 'Another teacher', coordinator: { firstName: 'Eric', lastName: 'Habimana', email: 'coord@example.rw', phone: '+250722000222', testDeliveryEmail: 'tests@example.rw' } }).expect(200);
      expect(corr.body.coordinator.fromLmsAccount).toBe(false);
    } finally {
      await openOnly(edition);
    }
  });

  it('closed, not yet open, draft and unknown editions', async () => {
    await openOnly(futureEdition);
    try {
      const res = await submit(form({ editionId: futureEdition })).expect(409);
      expect(res.body).toMatchObject({ code: 'REGISTRATION_CLOSED', details: { registrationState: 'NOT_YET_OPEN' } });
    } finally {
      await openOnly(edition);
    }
    expect((await submit(form({ editionId: closedEdition })).expect(409)).body.details).toEqual({ registrationState: 'CLOSED' });
    expect((await submit(form({ editionId: draftEdition })).expect(404)).body.code).toBe('EDITION_NOT_FOUND');
    expect((await submit(form({ editionId: randomUUID() })).expect(404)).body.code).toBe('EDITION_NOT_FOUND');
  });

  // ── The public check ────────────────────────────────────────────────────────

  describe('the check: status and date only', () => {
    const ALLOWED = ['edition', 'edition.id', 'edition.name', 'edition.year', 'registered', 'registration', 'registration.status', 'registration.submittedAt',
      'school', 'school.code', 'school.district', 'school.id', 'school.name'];
    const keysOf = (v: unknown, prefix = ''): string[] => (v && typeof v === 'object' && !Array.isArray(v)
      ? Object.entries(v).flatMap(([k, x]) => [prefix + k, ...keysOf(x, `${prefix}${k}.`)]) : []);
    const PII = ['jean.contact@example.rw', 'coord@example.rw', 'head@example.rw', 'tests@example.rw', '788123456', '788000111', '722000222', 'Uwase', 'Habimana', 'Mukamana', '123456789012', 'ROC27'];
    const check = (query: object) => http().get(`${P}/registrations/check`).query(query);
    const clean = (body: unknown) => {
      for (const k of keysOf(body)) expect(ALLOWED).toContain(k);
      const text = JSON.stringify(body);
      for (const v of PII) expect(text).not.toContain(v);
    };

    it('the public list of registered schools: school facts only, searchable, paged, never personal data', async () => {
      const LIST_KEYS = ['edition', 'edition.id', 'edition.name', 'edition.year', 'data', 'meta', 'meta.total', 'meta.page', 'meta.limit', 'meta.totalPages'];
      const ROW_KEYS = ['schoolName', 'schoolCode', 'province', 'district', 'sector', 'status', 'submittedAt'];
      const list = (query: object = {}) => http().get(`${P}/registrations/registered-schools`).query(query);
      const all = await list({ editionId: edition }).expect(200);
      expect(all.headers['cache-control']).toBe('no-store');
      for (const k of keysOf(all.body)) expect(LIST_KEYS).toContain(k);
      for (const row of all.body.data) expect(Object.keys(row).sort()).toEqual([...ROW_KEYS].sort());
      const text = JSON.stringify(all.body);
      for (const v of PII) expect(text).not.toContain(v);
      expect(all.body.edition).toEqual({ id: edition, year: 2027, name: 'Rwanda Olympiad Competition 2027' });
      expect(all.body.data.map((r: any) => r.schoolName)).toEqual(expect.arrayContaining(['GS Remera', 'Lycee Nouveau']));
      expect(all.body.data.find((r: any) => r.schoolName === 'GS Remera')).toMatchObject({ schoolCode: '110101', district: 'Gasabo', status: 'SUBMITTED' });
      // The current edition by default; search by name (any case) or code prefix; district filter; a page of at most 50.
      expect((await list().expect(200)).body.edition.id).toBe(edition);
      expect((await list({ editionId: edition, q: 'remera' }).expect(200)).body.data.map((r: any) => r.schoolCode)).toEqual(['110101']);
      expect((await list({ editionId: edition, q: '9876' }).expect(200)).body.data.map((r: any) => r.schoolName)).toEqual(['Lycee Nouveau']);
      expect((await list({ editionId: edition, district: 'Huye' }).expect(200)).body.data.every((r: any) => r.district === 'Huye')).toBe(true);
      expect((await list({ editionId: edition, limit: 100 }).expect(200)).body.meta.limit).toBe(50);
      await list({ q: 'x' }).expect(400);
      expect((await list({ editionId: draftEdition }).expect(200)).body).toMatchObject({ edition: null, data: [] });
    });

    it('registered (by id and by code), not registered, not-listed, unknown: the same shape, no personal data', async () => {
      const byId = await check({ schoolId: gasabo, editionId: edition }).expect(200);
      expect(byId.headers['cache-control']).toBe('no-store');
      expect(byId.body).toEqual({
        edition: { id: edition, year: 2027, name: 'Rwanda Olympiad Competition 2027' },
        school: { id: gasabo, name: 'GS Remera', code: '110101', district: 'Gasabo' },
        registered: true, registration: { status: 'SUBMITTED', submittedAt: expect.any(String) },
      });
      clean(byId.body);
      // Current edition (2027), by code.
      clean((await check({ schoolCode: '110101' }).expect(200)).body);
      const notRegistered = (await check({ schoolCode: '550505', editionId: edition }).expect(200)).body;
      expect(notRegistered).toEqual({ edition: expect.any(Object), school: null, registered: false, registration: null });   // inactive: not in the public directory
      const nl = (await check({ schoolCode: '987654', editionId: edition }).expect(200)).body;
      expect(nl).toEqual({ edition: expect.any(Object), school: { id: null, name: 'Lycee Nouveau', code: '987654', district: 'Gasabo' }, registered: true, registration: { status: 'SUBMITTED', submittedAt: expect.any(String) } });
      clean(nl);
      const unknown = (await check({ schoolCode: '000000', editionId: edition }).expect(200)).body;
      expect(unknown).toEqual({ edition: expect.any(Object), school: null, registered: false, registration: null });
      clean(unknown);
      const unregistered = (await check({ schoolId: randomUUID() }).expect(200)).body;
      expect(Object.keys(unregistered).sort()).toEqual(['edition', 'registered', 'registration', 'school']);
    });

    it('exactly one of schoolId (uuid) and schoolCode (6 digits); no partial codes', async () => {
      await check({}).expect(400);
      await check({ schoolId: gasabo, schoolCode: '110101' }).expect(400);
      await check({ schoolCode: '1101' }).expect(400);
      await check({ schoolCode: '11010a' }).expect(400);
      await check({ schoolId: 'abc' }).expect(400);
      await check({ schoolCode: '110101', q: 'x' }).expect(400);
    });
  });

  // ── Staff ──────────────────────────────────────────────────────────────────

  it('list: search, filters, sort and pagination', async () => {
    const get = (q: object) => http().get(`${A}/registrations`).set(as('ADMIN')).query(q).expect(200).then((r) => r.body);
    const all = await get({ editionId: edition, limit: 100 });
    expect(all.meta.total).toBe(5);
    expect(all.data[0]).toEqual({
      id: expect.any(String), reference: expect.stringMatching(/^ROC27-\d{6}$/), status: 'SUBMITTED', edition: { id: edition, year: 2027, name: 'Rwanda Olympiad Competition 2027' },
      school: expect.objectContaining({ name: expect.any(String) }), notListed: expect.any(Boolean), schoolType: expect.any(String),
      contactName: expect.any(String), coordinatorName: expect.any(String), studentCounts: expect.any(Object), totalStudents: expect.any(Number),
      flags: expect.any(Array), submittedAt: expect.any(String), updatedAt: expect.any(String),
    });
    expect((await get({ editionId: edition, q: 'ROC27-000001' })).data.map((r: any) => r.school.name)).toEqual(['GS Remera']);
    expect((await get({ editionId: edition, q: 'anne@example' })).data.map((r: any) => r.school.name)).toEqual(['Lycee Nouveau']);
    expect((await get({ editionId: edition, q: '2202' })).data.map((r: any) => r.school.name)).toEqual(['GS Huye']);
    expect((await get({ editionId: edition, q: 'Eric Habimana' })).meta.total).toBe(5);
    expect((await get({ editionId: edition, province: 'Southern Province' })).meta.total).toBe(1);
    expect((await get({ editionId: edition, district: 'Gasabo' })).meta.total).toBe(2);
    expect((await get({ editionId: edition, schoolType: 'PRIVATE' })).meta.total).toBe(1);
    expect((await get({ editionId: edition, status: 'APPROVED' })).meta.total).toBe(0);
    expect((await get({ editionId: edition, sort: 'reference', order: 'asc', limit: 2, page: 2 })).data.map((r: any) => r.reference)).toEqual(['ROC27-000003', 'ROC27-000004']);
    const byTotal = (await get({ editionId: edition, sort: 'total', order: 'desc' })).data.map((r: any) => r.totalStudents);
    expect(byTotal).toEqual([...byTotal].sort((a: number, b: number) => b - a));
    expect((await get({ editionId: edition, sort: 'schoolName' })).data[0].school.name).toBe('EP Musanze');
    await http().get(`${A}/registrations`).set(as('ADMIN')).query({ limit: 101 }).expect(400);
  });

  it('statistics', async () => {
    const s = (await http().get(`${A}/registrations/stats`).set(as('HEAD_COACH')).query({ editionId: edition }).expect(200)).body;
    expect(s).toMatchObject({
      total: 5, byStatus: { SUBMITTED: 5, UNDER_REVIEW: 0, NEEDS_CORRECTION: 0, APPROVED: 0, REJECTED: 0, WITHDRAWN: 0 },
      bySchoolType: { PUBLIC: 4, PRIVATE: 1, GOVERNMENT_AIDED: 0 }, notListed: 1, levelMismatch: 1,
      students: { primaryP5P6: 10, juniorS1S3: 85, seniorS4S5: 40, total: 135 },
    });
    expect(s.byProvince).toEqual(expect.arrayContaining([{ province: 'Kigali City', count: 3, students: 90 }]));
    expect(s.byDistrict).toEqual(expect.arrayContaining([{ province: 'Kigali City', district: 'Gasabo', count: 2, students: 60 }]));
  });

  it('detail: full for managers (audited), masked for view-only holders', async () => {
    const id = (await p().competitionRegistration.findFirstOrThrow({ where: { editionId: edition, schoolId: gasabo } })).id;
    const full = (await http().get(`${A}/registrations/${id}`).set(as('ADMIN')).expect(200)).body;
    expect(full).toMatchObject({
      masked: false, contact: { email: 'jean.contact@example.rw', phone: '+250788123456' }, schoolBank: { bankName: 'Umwalimu SACCO', accountNumber: '123456789012' },
      school: { levels: ['AL', 'OL'] }, history: [{ fromStatus: null, toStatus: 'SUBMITTED', reason: null, changedBy: null, at: expect.any(String) }],
    });
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_REGISTRATION_VIEWED', entityId: id } })).toBe(1);
    for (const who of ['HEAD_COACH', 'ROF_STAFF']) {
      const masked = (await http().get(`${A}/registrations/${id}`).set(as(who)).expect(200)).body;
      expect(masked.masked).toBe(true);
      expect(masked.contact.email).toBe('j***t@example.rw');
      expect(masked.contact.phone).toMatch(/^\+250•+456$/);
      expect(masked.coordinator.testDeliveryEmail).not.toBe('tests@example.rw');
      expect(masked.schoolBank).toEqual({ bankName: 'Umwalimu SACCO', accountNumber: '•••• 9012' });
      expect(JSON.stringify(masked)).not.toContain('123456789012');
    }
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_REGISTRATION_VIEWED', entityId: id } })).toBe(1);
    await http().get(`${A}/registrations/${randomUUID()}`).set(as('ADMIN')).expect(404);
  });

  it('status changes: a reason when needed, never the same status, history in order, view-only holders refused', async () => {
    const id = (await p().competitionRegistration.findFirstOrThrow({ where: { editionId: edition, schoolId: gasabo } })).id;
    const url = `${A}/registrations/${id}/status`;
    await http().post(url).set(as('ADMIN')).send({ toStatus: 'UNDER_REVIEW' }).expect(200);
    expect((await http().post(url).set(as('ADMIN')).send({ toStatus: 'UNDER_REVIEW' }).expect(409)).body.code).toBe('STATUS_UNCHANGED');
    expect((await http().post(url).set(as('ADMIN')).send({ toStatus: 'NEEDS_CORRECTION' }).expect(422)).body.errors).toEqual({ reason: expect.any(String) });
    const done = (await http().post(url).set(as('ADMIN')).send({ toStatus: 'NEEDS_CORRECTION', reason: 'Check the student numbers' }).expect(200)).body;
    expect(done.status).toBe('NEEDS_CORRECTION');
    expect(done.history.map((h: any) => [h.fromStatus, h.toStatus, h.reason])).toEqual([
      [null, 'SUBMITTED', null], ['SUBMITTED', 'UNDER_REVIEW', null], ['UNDER_REVIEW', 'NEEDS_CORRECTION', 'Check the student numbers'],
    ]);
    expect(done.history[2].changedBy).toEqual({ id: ctx.ids.admin, name: 'admin Test' });
    await http().post(url).set(as('HEAD_COACH')).send({ toStatus: 'APPROVED' }).expect(403);
  });

  it('a correction: the same rules as the form, a reason, audited with field names only', async () => {
    const id = (await p().competitionRegistration.findFirstOrThrow({ where: { editionId: edition, schoolId: gasabo } })).id;
    const url = `${A}/registrations/${id}`;
    expect((await http().patch(url).set(as('ADMIN')).send({ studentCounts: { primaryP5P6: 0, juniorS1S3: 25, seniorS4S5: 10 } }).expect(422)).body.errors).toEqual({ reason: expect.any(String) });
    expect((await http().patch(url).set(as('ADMIN')).send({ reason: 'Fix', headTeacher: { firstName: 'M4rie', lastName: 'X', email: 'h@example.rw', phone: '0788000111' } }).expect(422)).body.errors)
      .toEqual({ 'headTeacher.firstName': 'Use letters only (no numbers or symbols).' });
    expect((await http().patch(url).set(as('ADMIN')).send({ reason: 'Fix', editionId: edition2 }).expect(422)).body.errors).toEqual({ editionId: expect.any(String) });
    const out = (await http().patch(url).set(as('ADMIN')).send({ reason: 'Phone call with the school', studentCounts: { primaryP5P6: 0, juniorS1S3: 25, seniorS4S5: 10 }, schoolBank: null }).expect(200)).body;
    expect(out).toMatchObject({ totalStudents: 35, schoolBank: null });
    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'COMPETITION_REGISTRATION_CORRECTED', entityId: id } });
    expect(audit.metadata).toEqual({ reference: 'ROC27-000001', fields: ['juniorS1S3', 'schoolAccountNumber', 'schoolBankName', 'totalStudents'] });
    expect((await http().patch(url).set(as('ADMIN')).send({ reason: 'Again', studentCounts: { primaryP5P6: 0, juniorS1S3: 25, seniorS4S5: 10 } }).expect(400)).body.code).toBe('NO_CHANGES');
    await http().patch(url).set(as('ROF_STAFF')).send({ reason: 'x', comments: 'y' }).expect(403);
  });

  it('linking a not-listed registration to a directory school (proposed values kept; 409 when that school is registered)', async () => {
    const nl = await p().competitionRegistration.findFirstOrThrow({ where: { editionId: edition, schoolId: null } });
    const url = `${A}/registrations/${nl.id}/link-school`;
    expect((await http().post(url).set(as('ADMIN')).send({ schoolId: gasabo }).expect(409)).body.code).toBe('ALREADY_REGISTERED');
    const fresh = (await p().school.create({ data: { code: '987654', name: 'Lycee Nouveau (official)', location: 'Gasabo', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', source: 'OFFICIAL_LIST' } })).id;
    const out = (await http().post(url).set(as('ADMIN')).send({ schoolId: fresh }).expect(200)).body;
    expect(out).toMatchObject({ notListed: false, school: { id: fresh, name: 'Lycee Nouveau (official)' }, proposedSchool: { name: 'Lycee Nouveau', code: '987654', cell: 'Rukiri' } });
    expect(out.flags).not.toContain('SCHOOL_NOT_LISTED');
    expect((await p().competitionRegistration.findUniqueOrThrow({ where: { id: nl.id } })).schoolKey).toBe(`id:${fresh}`);
    expect((await http().post(url).set(as('ADMIN')).send({ schoolId: fresh }).expect(409)).body.code).toBe('SCHOOL_ALREADY_LINKED');
    // The directory school is now registered: a new submission for it is refused.
    expect((await submit(form({ school: { schoolId: fresh } })).expect(409)).body.code).toBe('ALREADY_REGISTERED');
  });

  it('export: CSV and Excel with full values (managers only), audited with filters and row count', async () => {
    const csv = await http().get(`${A}/registrations/export`).set(as('ADMIN')).query({ format: 'csv', editionId: edition }).expect(200);
    expect(csv.headers['content-disposition']).toBe('attachment; filename="competition-registrations-2027.csv"');
    expect(csv.text).toContain('Reference,Edition,Status');
    expect(csv.text).toContain('jean.contact@example.rw');
    expect(csv.text.trim().split('\r\n')).toHaveLength(6);
    const xlsx = await http().get(`${A}/registrations/export`).set(as('SUPER_ADMIN')).query({ format: 'xlsx', editionId: edition, district: 'Gasabo' })
      .buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(xlsx.headers['content-disposition']).toBe('attachment; filename="competition-registrations-2027.xlsx"');
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const audits = await p().auditLog.findMany({ where: { action: 'COMPETITION_REGISTRATIONS_EXPORTED' }, orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.metadata)).toEqual([
      { format: 'csv', filters: { editionId: edition }, rows: 5 },
      { format: 'xlsx', filters: { editionId: edition, district: 'Gasabo' }, rows: 2 },
    ]);
    await http().get(`${A}/registrations/export`).set(as('HEAD_COACH')).query({ format: 'csv' }).expect(403);
    await http().get(`${A}/registrations/export`).set(as('ADMIN')).query({ format: 'pdf' }).expect(400);
  });

  it('editions: list (view), create and change (manage), closes after it opens, one per year, audited', async () => {
    const list = (await http().get(`${A}/editions`).set(as('HEAD_COACH')).expect(200)).body.editions;
    expect(list.map((e: any) => e.year)).toEqual([2030, 2029, 2028, 2027, 2026]);
    expect(list.find((e: any) => e.year === 2027)).toMatchObject({ registrations: 5, registrationState: 'OPEN' });
    const body = { year: 2031, name: 'ROC 2031', status: 'DRAFT', registrationOpensAt: days(100).toISOString(), registrationClosesAt: days(130).toISOString() };
    await http().post(`${A}/editions`).set(as('HEAD_COACH')).send(body).expect(403);
    const created = (await http().post(`${A}/editions`).set(as('ADMIN')).send(body).expect(201)).body;
    expect(created).toMatchObject({ year: 2031, status: 'DRAFT', registrationState: 'CLOSED' });
    expect((await http().post(`${A}/editions`).set(as('ADMIN')).send(body).expect(409)).body.code).toBe('EDITION_YEAR_TAKEN');
    expect((await http().post(`${A}/editions`).set(as('ADMIN')).send({ ...body, year: 2032, registrationClosesAt: days(90).toISOString() }).expect(422)).body.errors)
      .toEqual({ registrationClosesAt: expect.any(String) });
    await http().post(`${A}/editions`).set(as('ADMIN')).send({ ...body, year: 2019 }).expect(400);
    // The competition day and the information for schools (owner 2026-12-08): optional; the day must follow the opening.
    expect((await http().post(`${A}/editions`).set(as('ADMIN')).send({ ...body, year: 2034, competitionDate: days(50).toISOString() }).expect(422)).body.errors)
      .toEqual({ competitionDate: expect.any(String) });
    await http().post(`${A}/editions`).set(as('ADMIN')).send({ ...body, year: 2034, schoolInformation: 'x'.repeat(4001) }).expect(400);
    const day = days(140).toISOString();
    const details = (await http().patch(`${A}/editions/${created.id}`).set(as('ADMIN')).send({ competitionDate: day, schoolInformation: '  Bring a pencil.  ' }).expect(200)).body;
    expect(details).toMatchObject({ competitionDate: day, schoolInformation: 'Bring a pencil.' });
    expect((await http().patch(`${A}/editions/${created.id}`).set(as('ADMIN')).send({ competitionDate: null, schoolInformation: null }).expect(200)).body)
      .toMatchObject({ competitionDate: null, schoolInformation: null });
    const changed = (await http().patch(`${A}/editions/${created.id}`).set(as('ADMIN')).send({ status: 'CLOSED', closedMessage: 'See you next year.' }).expect(200)).body;
    expect(changed).toMatchObject({ status: 'CLOSED', message: 'See you next year.' });
    await http().patch(`${A}/editions/${created.id}`).set(as('ROF_STAFF')).send({ status: 'OPEN' }).expect(403);
    expect(await p().auditLog.count({ where: { action: { in: ['COMPETITION_EDITION_CREATED', 'COMPETITION_EDITION_UPDATED'] }, entityId: created.id } })).toBe(4);
    // At most one OPEN edition: the API says which one is open; the database index refuses a second one too.
    const second = (await http().patch(`${A}/editions/${created.id}`).set(as('ADMIN')).send({ status: 'OPEN' }).expect(409)).body;
    expect(second).toMatchObject({ code: 'ANOTHER_EDITION_OPEN', message: expect.stringContaining('Rwanda Olympiad Competition 2027') });
    expect((await http().post(`${A}/editions`).set(as('ADMIN')).send({ ...body, year: 2033, status: 'OPEN' }).expect(409)).body.code).toBe('ANOTHER_EDITION_OPEN');
    await expect(p().competitionEdition.update({ where: { id: created.id }, data: { status: 'OPEN' } })).rejects.toMatchObject({ code: 'P2002' });
    // An edition with registrations cannot be deleted (Restrict).
    await expect(p().competitionEdition.delete({ where: { id: edition } })).rejects.toBeTruthy();
  });

  // ── Permissions ─────────────────────────────────────────────────────────────

  it('the permission matrix: every role and anonymous on each class of competitions route', async () => {
    const reg = (await p().competitionRegistration.findFirstOrThrow({ where: { editionId: edition } })).id;
    const ROLES = ['SUPER_ADMIN', 'ADMIN', 'HEAD_COACH', 'ROF_STAFF', 'MENTOR', 'TEACHER', 'STUDENT', 'anonymous'] as const;
    const classes: Array<[string, () => any, Record<(typeof ROLES)[number], number>]> = [
      ['public check', () => http().get(`${P}/registrations/check`).query({ schoolCode: '110101' }),
        { SUPER_ADMIN: 200, ADMIN: 200, HEAD_COACH: 200, ROF_STAFF: 200, MENTOR: 200, TEACHER: 200, STUDENT: 200, anonymous: 200 }],
      ['registrations.view', () => http().get(`${A}/registrations/${reg}`),
        { SUPER_ADMIN: 200, ADMIN: 200, HEAD_COACH: 200, ROF_STAFF: 200, MENTOR: 403, TEACHER: 403, STUDENT: 403, anonymous: 401 }],
      ['registrations.manage', () => http().get(`${A}/registrations/export`).query({ format: 'csv' }),
        { SUPER_ADMIN: 200, ADMIN: 200, HEAD_COACH: 403, ROF_STAFF: 403, MENTOR: 403, TEACHER: 403, STUDENT: 403, anonymous: 401 }],
      ['resources.view', () => http().get(`${P}/resources`),
        { SUPER_ADMIN: 200, ADMIN: 200, HEAD_COACH: 200, ROF_STAFF: 200, MENTOR: 200, TEACHER: 200, STUDENT: 200, anonymous: 401 }],
      ['resources.manage', () => http().get(`${A}/resources`),
        { SUPER_ADMIN: 200, ADMIN: 200, HEAD_COACH: 200, ROF_STAFF: 200, MENTOR: 403, TEACHER: 403, STUDENT: 403, anonymous: 401 }],
    ];
    const got: Record<string, Record<string, number>> = {};
    const want: Record<string, Record<string, number>> = {};
    for (const [name, req, expected] of classes) {
      got[name] = {};
      want[name] = expected;
      for (const role of ROLES) got[name][role] = (await (role === 'anonymous' ? req() : req().set(as(role)))).status;
    }
    expect(got).toEqual(want);
  });

  it('the coordinator in the LMS (owner 2026-12-08): a new Teacher at once; an existing Teacher linked on approval; another role unchanged; a not-listed school after linking', async () => {
    await openOnly(edition);
    const mk = (code: string, name: string) => p().school.create({ data: { code, name, location: 'Gasabo', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', ownership: 'PUBLIC', source: 'OFFICIAL_LIST' } });
    const s1 = (await mk('660601', 'GS Coordinator One')).id, s2 = (await mk('660602', 'GS Coordinator Two')).id, s3 = (await mk('660603', 'GS Coordinator Three')).id;
    const detail = async (id: string) => (await http().get(`${A}/registrations/${id}`).set(as('ADMIN')).expect(200)).body;
    const approve = (id: string) => http().post(`${A}/registrations/${id}/status`).set(as('ADMIN')).send({ toStatus: 'APPROVED' }).expect(200);
    const coordinator = (email: string, i: number) => ({ firstName: 'Alice', lastName: 'Nshuti', email, phone: `+25072200033${i}`, testDeliveryEmail: `tests${i}@example.rw` });

    // 1. No account: a Teacher at once, linked to the school (its primary: it had none), with an invitation to choose a password.
    const r1 = (await submit(form({ school: { schoolId: s1 }, coordinator: coordinator('alice.new@example.rw', 1) })).expect(201)).body.registration;
    const alice = await p().user.findFirstOrThrow({ where: { email: 'alice.new@example.rw' } });
    expect(alice).toMatchObject({ role: 'TEACHER', username: 'alice.new', firstName: 'Alice', lastName: 'Nshuti', passwordHash: null, activatedAt: null, isApproved: true, country: 'RW' });
    expect(await p().teacherSchoolAssignment.findUniqueOrThrow({ where: { teacherId_schoolId: { teacherId: alice.id, schoolId: s1 } } })).toMatchObject({ isActive: true, role: 'PRIMARY' });
    expect(await p().accountActivationToken.count({ where: { userId: alice.id, purpose: 'INVITATION' } })).toBe(1);
    expect(await p().emailDelivery.count({ where: { recipientEmail: 'alice.new@example.rw', subject: { contains: 'Activate your account' } } })).toBe(1);
    const confirmation = await p().emailDelivery.findFirstOrThrow({ where: { recipientEmail: 'alice.new@example.rw', subject: { contains: r1.reference } } });
    expect(confirmation.body).toContain('Alice Nshuti now has a teacher account for GS Coordinator One on the ROF learning platform.');
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_COORDINATOR_ACCOUNT_CREATED', entityId: r1.id } })).toBe(1);
    expect((await detail(r1.id)).coordinator.lmsAccount).toBe('LINKED_TO_SCHOOL');

    // 2. Already a Teacher (of another school): nothing from the public form; linked when staff approve.
    const r2 = (await submit(form({ school: { schoolId: s2 }, coordinator: coordinator('Alice.New@Example.rw', 2) })).expect(201)).body.registration;
    expect(await p().user.count({ where: { email: { equals: 'alice.new@example.rw', mode: 'insensitive' } } })).toBe(1);
    expect(await p().teacherSchoolAssignment.count({ where: { teacherId: alice.id, schoolId: s2 } })).toBe(0);
    expect((await detail(r2.id)).coordinator.lmsAccount).toBe('TEACHER_NOT_LINKED');
    const approved = (await approve(r2.id)).body;
    expect(approved.coordinator.lmsAccount).toBe('LINKED_TO_SCHOOL');
    expect(await p().teacherSchoolAssignment.findUniqueOrThrow({ where: { teacherId_schoolId: { teacherId: alice.id, schoolId: s2 } } })).toMatchObject({ isActive: true, assignedById: ctx.ids.admin });
    expect(await p().teacherSchoolAssignment.findUniqueOrThrow({ where: { teacherId_schoolId: { teacherId: alice.id, schoolId: s1 } } })).toMatchObject({ isActive: true });
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_COORDINATOR_LINKED', entityId: r2.id } })).toBe(1);

    // 3. Another role (a student): no account, no link, even when approved.
    const student = await p().user.findFirstOrThrow({ where: { username: 'student.j' } });
    const r3 = (await submit(form({ school: { schoolId: s3 }, coordinator: coordinator(student.email, 3) })).expect(201)).body.registration;
    await approve(r3.id);
    expect(await p().teacherSchoolAssignment.count({ where: { teacherId: student.id } })).toBe(0);
    expect((await p().user.findUniqueOrThrow({ where: { id: student.id } })).role).toBe('STUDENT');
    expect((await detail(r3.id)).coordinator.lmsAccount).toBe('OTHER_ROLE');

    // 4. A not-listed school: no account until staff link the registration to a directory school.
    const r4 = (await submit(form({
      school: { notListed: { name: 'Lycee Coordinator', code: '660604', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', cell: 'Rukiri' } },
      coordinator: coordinator('bob.new@example.rw', 4),
    })).expect(201)).body.registration;
    expect(await p().user.count({ where: { email: 'bob.new@example.rw' } })).toBe(0);
    expect((await detail(r4.id)).coordinator.lmsAccount).toBe('NO_ACCOUNT');
    const s4 = (await mk('660604', 'Lycee Coordinator (official)')).id;
    await http().post(`${A}/registrations/${r4.id}/link-school`).set(as('ADMIN')).send({ schoolId: s4 }).expect(200);
    const bob = await p().user.findFirstOrThrow({ where: { email: 'bob.new@example.rw' } });
    expect(await p().teacherSchoolAssignment.count({ where: { teacherId: bob.id, schoolId: s4, isActive: true } })).toBe(1);
    expect(await p().emailDelivery.count({ where: { recipientEmail: 'bob.new@example.rw', subject: { contains: 'Activate your account' } } })).toBe(1);
  });

  it('the check is rate-limited (429 after 20 a minute from one address)', async () => {
    process.env.THROTTLE_DISABLED = 'false';
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 22; i++) statuses.push((await http().get(`${P}/registrations/check`).query({ schoolCode: '110101' })).status);
      expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
      expect(statuses.slice(20)).toEqual([429, 429]);
    } finally {
      process.env.THROTTLE_DISABLED = 'true';
    }
  });
  it('an Administrator removes a registration for good (owner 2026-12-09): history gone, audited with the reason, the school can register again', async () => {
    await openOnly(edition);
    const school = (await p().school.create({ data: { code: '660701', name: 'GS Remove Test', location: 'Gasabo', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', ownership: 'PUBLIC', source: 'OFFICIAL_LIST' } })).id;
    const first = (await submit(form({ school: { schoolId: school } })).expect(201)).body.registration;
    await http().post(`${A}/registrations/${first.id}/status`).set(as('ADMIN')).send({ toStatus: 'APPROVED' }).expect(200);
    // Registered: a second registration for the school is refused.
    expect((await submit(form({ school: { schoolId: school } }))).status).toBe(409);

    const url = `${A}/registrations/${first.id}/remove`;
    // Viewers cannot remove (competitions.registrations.manage); a reason is required.
    await http().post(url).set(as('HEAD_COACH')).send({ reason: 'The school asked.' }).expect(403);
    const noReason = await http().post(url).set(as('ADMIN')).send({ reason: '  ' });
    expect([noReason.status, noReason.body.errors?.reason]).toEqual([422, 'Give the reason (at least 3 characters).']);
    expect(await p().competitionRegistration.count({ where: { id: first.id } })).toBe(1);

    const removed = await http().post(url).set(as('ADMIN')).send({ reason: 'The school asked to register again with new details.' }).expect(200);
    expect(removed.body).toEqual({ removed: true, reference: first.reference });
    expect(await p().competitionRegistration.count({ where: { id: first.id } })).toBe(0);
    expect(await p().competitionRegistrationStatusChange.count({ where: { registrationId: first.id } })).toBe(0);
    await http().get(`${A}/registrations/${first.id}`).set(as('ADMIN')).expect(404);
    await http().post(url).set(as('ADMIN')).send({ reason: 'Again.' }).expect(404);
    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'COMPETITION_REGISTRATION_REMOVED', entityId: first.id } });
    expect(audit.metadata).toMatchObject({ reference: first.reference, schoolId: school, status: 'APPROVED', reason: 'The school asked to register again with new details.' });

    // The public check no longer finds it, and the school registers again with a new reference.
    expect((await http().get(`${P}/registrations/check`).query({ schoolId: school }).expect(200)).body.registered).toBe(false);
    const again = (await submit(form({ school: { schoolId: school } })).expect(201)).body.registration;
    expect(again.reference).not.toBe(first.reference);
  });
});
