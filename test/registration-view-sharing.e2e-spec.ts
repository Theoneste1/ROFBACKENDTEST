/**
 * Registration data views shared through Reports (owner 2026-12-15: "when I create the report, I should be able to
 * share it with the people"), end to end:
 *  - a Super Administrator shares a saved view: one report that follows the view (created once, renamed with it);
 *  - its access is set in Reports (a person, a role, a school's teachers; view or download; never edit, never students);
 *  - readers see the view's rows and columns, live; a school grant shows that school's students only; downloads need
 *    the download level; nobody changes it in Reports; personal columns are recorded in the access log;
 *  - an Administrator without a grant never sees it (it is not every report builder's report);
 *  - deleting the view ends the sharing.
 */
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

describe('Registration data views shared through Reports (e2e)', () => {
  let ctx: TestContext;
  let sa: string, sa2: string, admin: string, teacher: string, student: string;
  let otherSchoolStudentId = '';
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const B = '/api/v1/admin/registration-data';
  const R = '/api/v1/reports';
  const AND = (...conditions: object[]) => ({ combinator: 'AND', conditions });
  const c = (field: string, operator: string, value?: unknown) => ({ field, operator, value });
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };

  beforeAll(async () => {
    process.env.TEACHERS_ENABLED = 'true';
    ctx = await createTestApp();
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const make = (username: string, role: string, extra: Record<string, unknown> = {}) => p().user.create({
      data: { username, firstName: username, lastName: 'Share', email: `${username}@test.local`, role: role as never, passwordHash: hash, activatedAt: new Date(), ...extra },
    });
    await make('rv.sa', 'SUPER_ADMIN');
    await make('rv.sa2', 'SUPER_ADMIN');
    const j = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { schoolId: true, divisionId: true } });
    await p().user.update({ where: { id: ctx.ids.studentJunior }, data: { dateOfBirth: new Date('2011-03-04T00:00:00Z'), phone: '+250788123123' } });
    const t = await make('rv.teacher', 'TEACHER');
    await p().teacherSchoolAssignment.create({ data: { teacherId: t.id, schoolId: j.schoolId!, role: 'PRIMARY' } });
    const other = await p().school.create({ data: { name: 'Other School', location: 'Huye' } });
    otherSchoolStudentId = (await make('rv.other', 'STUDENT', { schoolId: other.id, gradeLevel: 'S2', divisionId: j.divisionId, dateOfBirth: new Date('1990-01-01T00:00:00Z') })).id;
    [sa, sa2, admin, teacher, student] = await Promise.all(['rv.sa', 'rv.sa2', 'admin', 'rv.teacher', 'student.j'].map((u) => login(ctx, u)));
  }, 180_000);
  afterAll(async () => { await ctx?.app.close(); });

  let viewId = '';
  let reportId = '';
  it('a Super Administrator shares a saved view: one report that follows it', async () => {
    const view = { name: 'Students with their birth dates', category: 'STUDENTS', columns: ['user.firstName', 'user.lastName', 'user.dateOfBirth', 'user.phone'],
      filter: AND(c('user.firstName', 'isNotEmpty')), sort: [{ field: 'user.dateOfBirth', dir: 'asc' }] };
    viewId = (await http().post(`${B}/saved-filters`).set(bearer(sa)).send(view).expect(201)).body.id;
    const first = (await http().post(`${B}/saved-filters/${viewId}/report`).set(bearer(sa)).expect(200)).body;
    expect(first).toMatchObject({ created: true });
    reportId = first.reportId;
    expect((await http().post(`${B}/saved-filters/${viewId}/report`).set(bearer(sa)).expect(200)).body).toEqual({ reportId, created: false });
    // Only the view's owner shares it; nobody else reaches the action.
    expect(await code(http().post(`${B}/saved-filters/${viewId}/report`).set(bearer(sa2)))).toEqual([404, 'NOT_FOUND']);
    expect((await http().post(`${B}/saved-filters/${viewId}/report`).set(bearer(admin))).status).toBe(403);
    const r = (await http().get(`${R}/${reportId}`).set(bearer(sa)).expect(200)).body;
    expect(r).toMatchObject({ name: 'Students with their birth dates', source: 'REGISTRATION_VIEW' });
  });

  it('not every report builder\'s report: an Administrator without a grant does not see it', async () => {
    expect((await http().get(R).set(bearer(admin)).expect(200)).body.map((x: any) => x.id)).not.toContain(reportId);
    expect((await http().get(`${R}/${reportId}`).set(bearer(admin))).status).toBe(404);
    expect((await http().get(`${R}/${reportId}/run`).set(bearer(student))).status).toBeGreaterThanOrEqual(403);
  });

  it('access set in Reports: a school\'s teachers (view), Administrators (download); never edit, never students', async () => {
    expect(await code(http().put(`${R}/${reportId}/grants`).set(bearer(sa)).send({ grants: [{ role: 'STUDENT', canView: true, canDownload: false, canEdit: false }] })))
      .toEqual([400, 'GRANTEE_NOT_ALLOWED']);
    const school = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { schoolId: true } })).schoolId!;
    await http().put(`${R}/${reportId}/grants`).set(bearer(sa)).send({ grants: [
      { schoolId: school, canView: true, canDownload: false, canEdit: true },
      { role: 'ADMIN', canView: true, canDownload: true, canEdit: true },
    ] }).expect(200);
    const grants = await p().customReportGrant.findMany({ where: { reportId } });
    expect(grants).toHaveLength(2);
    expect(grants.every((g) => !g.canEdit)).toBe(true);
  });

  it('readers see the view\'s rows and columns; a school grant shows that school\'s students only; downloads need the level', async () => {
    const t = (await http().get(`${R}/${reportId}/run`).set(bearer(teacher)).expect(200)).body;
    expect(t.columns.map((x: any) => x.label)).toEqual(expect.arrayContaining(['Date of birth']));
    const tText = JSON.stringify(t.rows);
    expect(tText).toContain('student.j');
    expect(tText).not.toContain('rv.other');   // another school's student
    expect(await code(http().get(`${R}/${reportId}/export`).query({ format: 'csv' }).set(bearer(teacher)))).toEqual([403, 'REPORT_ACCESS_DENIED']);
    const a = (await http().get(`${R}/${reportId}/run`).set(bearer(admin)).expect(200)).body;
    expect(JSON.stringify(a.rows)).toContain('rv.other');
    expect(a.meta.total).toBeGreaterThanOrEqual(2);
    const csv = await http().get(`${R}/${reportId}/export`).query({ format: 'csv' }).set(bearer(admin)).buffer(true)
      .parse((res, cb) => { let d = ''; res.on('data', (x) => { d += x; }); res.on('end', () => cb(null, d)); }).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.body).toContain('Date of birth');
    expect((await http().get(`${R}/${reportId}/summary`).set(bearer(admin)).expect(200)).body.total).toBe(a.meta.total);
    expect(await p().auditLog.count({ where: { action: 'REPORT_PERSONAL_DATA_SHOWN', entityId: reportId } })).toBeGreaterThan(0);
  });

  it('nobody changes it in Reports; only its owner manages access', async () => {
    const body = { name: 'Changed', source: 'REGISTRATION_VIEW', columns: ['user.firstName'], filters: [], sort: [] };
    expect(await code(http().put(`${R}/${reportId}`).set(bearer(sa)).send(body))).toEqual([409, 'EDIT_IN_REGISTRATION_DATA']);
    expect((await http().put(`${R}/${reportId}`).set(bearer(admin)).send(body)).status).toBeGreaterThanOrEqual(400);
    expect((await http().put(`${R}/${reportId}/grants`).set(bearer(admin)).send({ grants: [] })).status).toBe(403);
    expect((await http().get(`${R}/${reportId}/access-log`).set(bearer(sa)).expect(200)).body.entries.length).toBeGreaterThan(0);
  });

  it('it follows the view: new columns and name; deleting the view ends the sharing', async () => {
    const v = (await http().get(`${B}/saved-filters`).set(bearer(sa)).expect(200)).body.find((x: any) => x.id === viewId);
    await http().put(`${B}/saved-filters/${viewId}`).set(bearer(sa)).send({ name: 'Birth dates (no phones)', category: 'STUDENTS', columns: ['user.firstName', 'user.dateOfBirth'], filter: v.filter, sort: v.sort }).expect(200);
    const a = (await http().get(`${R}/${reportId}/run`).set(bearer(admin)).expect(200)).body;
    expect(a.report.name).toBe('Birth dates (no phones)');
    expect(a.columns).toHaveLength(2);
    expect(JSON.stringify(a.rows)).not.toContain('788123123');
    await http().delete(`${B}/saved-filters/${viewId}`).set(bearer(sa)).expect(200);
    expect((await http().get(`${R}/${reportId}/run`).set(bearer(admin))).status).toBe(404);
    expect((await http().get(R).set(bearer(teacher)).expect(200)).body.map((x: any) => x.id)).not.toContain(reportId);
    expect(otherSchoolStudentId).not.toBe('');
  });
});
