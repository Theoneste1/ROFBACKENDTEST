/**
 * Sidebar Menu Management (owner 2026-12-06): administrators hide sidebar menus per role; navigation only.
 *
 *  - No rows: nothing hidden, for every role (the sidebar exactly as before).
 *  - An Administrator (settings.manage) hides menus of a role (audited); users of that role read them at once from
 *    GET /me/sidebar, users of other roles are unaffected; "restore defaults" shows everything again (audited).
 *  - The portal home and Platform settings can never be hidden; links of another portal are refused.
 *  - Only the Super Administrator sees and changes the Super Administrator's sidebar.
 *  - Coaches and Students cannot manage it. Hiding changes no permission: the hidden page's API still answers.
 */
import { createTestApp, login, bearer, type TestContext } from './helpers.js';

describe('Sidebar Menu Management (e2e)', () => {
  let ctx: TestContext;
  let admin: string, coach: string, student: string, superAdmin: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const A = '/api/v1/admin/sidebar-visibility';
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    student = await login(ctx, 'student.j');
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    await p().user.create({ data: { username: 'sidebar.sa', firstName: 'Sidebar', lastName: 'Super', email: 'sidebar.sa@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    superAdmin = await login(ctx, 'sidebar.sa');
  });
  afterAll(async () => { await ctx?.app.close(); });

  it('by default nothing is hidden, for any role; the capability is advertised', async () => {
    expect((await http().get('/api/v1').expect(200)).body.capabilities.features).toContain('sidebarVisibility');
    for (const t of [admin, coach, student, superAdmin]) {
      expect((await http().get('/api/v1/me/sidebar').set(bearer(t)).expect(200)).body.hidden).toEqual([]);
    }
    const list = (await http().get(A).set(bearer(admin)).expect(200)).body;
    expect(list.roles.every((r: any) => r.hidden.length === 0 && r.updatedAt === null)).toBe(true);
  });

  it('an Administrator hides coach menus: Coaches see it at once, other roles are unaffected; audited', async () => {
    const saved = (await http().put(`${A}/MENTOR`).set(bearer(admin)).send({ hidden: ['/mentor/reviews', '/mentor/assignments', '/mentor/reviews'] }).expect(200)).body;
    expect(saved).toMatchObject({ role: 'MENTOR', portal: '/mentor', hidden: ['/mentor/assignments', '/mentor/reviews'], protected: ['/mentor/dashboard'] });
    expect(saved.updatedAt).toEqual(expect.any(String));

    expect((await http().get('/api/v1/me/sidebar').set(bearer(coach)).expect(200)).body).toEqual({ role: 'MENTOR', hidden: ['/mentor/assignments', '/mentor/reviews'] });
    expect((await http().get('/api/v1/me/sidebar').set(bearer(student)).expect(200)).body.hidden).toEqual([]);
    expect((await http().get('/api/v1/me/sidebar').set(bearer(admin)).expect(200)).body.hidden).toEqual([]);

    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'SIDEBAR_VISIBILITY_SET', entityId: 'MENTOR' } });
    expect(audit.metadata).toMatchObject({ role: 'MENTOR', hidden: ['/mentor/assignments', '/mentor/reviews'], added: ['/mentor/assignments', '/mentor/reviews'], shownAgain: [] });

    // Saving the same list again changes nothing and writes no audit entry.
    await http().put(`${A}/MENTOR`).set(bearer(admin)).send({ hidden: ['/mentor/reviews', '/mentor/assignments'] }).expect(200);
    expect(await p().auditLog.count({ where: { action: 'SIDEBAR_VISIBILITY_SET', entityId: 'MENTOR' } })).toBe(1);

    // Showing one again: only the other stays hidden.
    await http().put(`${A}/MENTOR`).set(bearer(admin)).send({ hidden: ['/mentor/reviews'] }).expect(200);
    expect((await http().get('/api/v1/me/sidebar').set(bearer(coach)).expect(200)).body.hidden).toEqual(['/mentor/reviews']);
  });

  it('hiding changes no permission: the API behind a hidden menu still answers', async () => {
    const before = (await http().get('/api/v1/me/permissions').set(bearer(coach)).expect(200)).body;
    await http().put(`${A}/MENTOR`).set(bearer(admin)).send({ hidden: ['/mentor/courses'] }).expect(200);
    const after = (await http().get('/api/v1/me/permissions').set(bearer(coach)).expect(200)).body;
    expect(after).toEqual(before);
    expect(after.permissions).toContain('courses.view');
  });

  it('the home page and Platform settings can never be hidden; links of another portal are refused', async () => {
    expect(await code(http().put(`${A}/ADMIN`).set(bearer(admin)).send({ hidden: ['/admin/settings'] }))).toEqual([400, 'PROTECTED_SIDEBAR_MENUS']);
    expect(await code(http().put(`${A}/ADMIN`).set(bearer(admin)).send({ hidden: ['/admin/dashboard'] }))).toEqual([400, 'PROTECTED_SIDEBAR_MENUS']);
    expect(await code(http().put(`${A}/STUDENT`).set(bearer(admin)).send({ hidden: ['/student/dashboard'] }))).toEqual([400, 'PROTECTED_SIDEBAR_MENUS']);
    expect(await code(http().put(`${A}/STUDENT`).set(bearer(admin)).send({ hidden: ['/admin/users'] }))).toEqual([400, 'INVALID_SIDEBAR_MENUS']);
    expect(await code(http().put(`${A}/STUDENT`).set(bearer(admin)).send({ hidden: ['javascript:alert(1)'] }))).toEqual([400, 'INVALID_SIDEBAR_MENUS']);
    expect(await code(http().put(`${A}/NOBODY`).set(bearer(admin)).send({ hidden: [] }))).toEqual([404, 'UNKNOWN_ROLE']);
    expect(await code(http().put(`${A}/STUDENT`).set(bearer(admin)).send({ hidden: 'x' }))).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('only the Super Administrator sees and changes the Super Administrator sidebar', async () => {
    expect((await http().get(A).set(bearer(admin)).expect(200)).body.roles.map((r: any) => r.role)).not.toContain('SUPER_ADMIN');
    expect((await http().get(A).set(bearer(superAdmin)).expect(200)).body.roles.map((r: any) => r.role)).toContain('SUPER_ADMIN');

    expect(await code(http().put(`${A}/SUPER_ADMIN`).set(bearer(admin)).send({ hidden: ['/admin/tests'] }))).toEqual([403, 'SUPER_ADMIN_ONLY']);
    expect(await code(http().delete(`${A}/SUPER_ADMIN`).set(bearer(admin)))).toEqual([403, 'SUPER_ADMIN_ONLY']);

    await http().put(`${A}/SUPER_ADMIN`).set(bearer(superAdmin)).send({ hidden: ['/admin/tests'] }).expect(200);
    expect((await http().get('/api/v1/me/sidebar').set(bearer(superAdmin)).expect(200)).body.hidden).toEqual(['/admin/tests']);
    // Administrators are a separate role: their sidebar is unchanged.
    expect((await http().get('/api/v1/me/sidebar').set(bearer(admin)).expect(200)).body.hidden).toEqual([]);
  });

  it('Coaches and Students cannot manage sidebars', async () => {
    for (const t of [coach, student]) {
      expect((await http().get(A).set(bearer(t))).status).toBe(403);
      expect((await http().put(`${A}/STUDENT`).set(bearer(t)).send({ hidden: [] })).status).toBe(403);
      expect((await http().delete(`${A}/STUDENT`).set(bearer(t))).status).toBe(403);
    }
    expect((await http().get('/api/v1/me/sidebar')).status).toBe(401);
  });

  it('restore defaults: every menu shows again (audited once; nothing to restore writes nothing)', async () => {
    const reset = (await http().delete(`${A}/MENTOR`).set(bearer(admin)).expect(200)).body;
    expect(reset).toMatchObject({ role: 'MENTOR', hidden: [], updatedAt: null });
    expect((await http().get('/api/v1/me/sidebar').set(bearer(coach)).expect(200)).body.hidden).toEqual([]);
    expect(await p().auditLog.count({ where: { action: 'SIDEBAR_VISIBILITY_RESET', entityId: 'MENTOR' } })).toBe(1);
    await http().delete(`${A}/MENTOR`).set(bearer(admin)).expect(200);
    expect(await p().auditLog.count({ where: { action: 'SIDEBAR_VISIBILITY_RESET', entityId: 'MENTOR' } })).toBe(1);
  });
});
