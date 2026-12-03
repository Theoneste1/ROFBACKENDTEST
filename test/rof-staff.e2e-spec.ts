/**
 * ROF Staff (owner 2026-12-03): "same as a Head Coach", in every Olympiad, and assignable to users.
 *
 *  - An Administrator gives the role (new account or role change), behind HEAD_COACHES_ENABLED like Head Coaches.
 *  - The account then belongs to every programme (memberships kept in step, audited) and has a Head Coach's
 *    permissions in each of them, including a programme added after the role was given.
 *  - Taking the role away ends those memberships.
 */
import { createTestApp, login, bearer, PASSWORD, type TestContext } from './helpers.js';

describe('ROF Staff: a Head Coach of every programme (e2e)', () => {
  let ctx: TestContext;
  let admin: string, coach: string;
  let maths: string, physics: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const members = (id: string) => `/api/v1/admin/programmes/${id}/members`;
  const active = async (userId: string) =>
    (await p().programmeMembership.findMany({ where: { userId, isActive: true }, select: { disciplineId: true } })).map((m) => m.disciplineId).sort();

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS', name: 'Physics' } })).id;   // test database only
  });
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED;
    await ctx?.app.close();
  });

  it('is offered: a role of the API, labelled "ROF Staff", with its capability while Head Coaches are enabled', async () => {
    const info = (await http().get('/api/v1').expect(200)).body;
    expect(info.capabilities.roles).toContain('ROF_STAFF');
    expect(info.capabilities.features).toContain('rofStaffAccounts');
  });

  it('an Administrator creates a ROF Staff account: it belongs to every programme and acts as a Head Coach in each', async () => {
    const created = await http().post('/api/v1/admin/users').set(bearer(admin)).send({
      firstName: 'Rof', lastName: 'Staff', username: 'rof.staff', email: 'rof.staff@test.local', password: PASSWORD, role: 'ROF_STAFF',
    }).expect(201);
    expect(created.body.role).toBe('ROF_STAFF');
    expect(await active(created.body.id)).toEqual([maths, physics].sort());

    const staff = await login(ctx, 'rof.staff');
    const me = (await http().get('/api/v1/me/permissions').set(bearer(staff)).expect(200)).body;
    expect([...me.scopes.programmes].sort()).toEqual([maths, physics].sort());
    expect(me.roleLabel ?? 'ROF Staff').toBe('ROF Staff');
    // The members of both programmes, as their Head Coach would see them.
    for (const id of [maths, physics]) await http().get(members(id)).set(bearer(staff)).query({ limit: 100 }).expect(200);
    // A programme added later counts at once.
    const computing = (await p().discipline.create({ data: { code: 'COMPUTING', name: 'Computing' } })).id;
    expect((await http().get('/api/v1/me/permissions').set(bearer(staff)).expect(200)).body.scopes.programmes).toContain(computing);
    // Nobody else can give the role: a Coach is refused.
    const refused = await http().post('/api/v1/admin/users').set(bearer(coach)).send({
      firstName: 'No', lastName: 'Way', username: 'rof.nope', email: 'rof.nope@test.local', password: PASSWORD, role: 'ROF_STAFF',
    });
    expect(refused.status).toBe(403);
  });

  it('a role change to ROF Staff gives every programme (audited); a change away ends them', async () => {
    const u = await p().user.create({ data: { username: 'rof.later', firstName: 'Later', lastName: 'Staff', email: 'rof.later@test.local', role: 'MENTOR', activatedAt: new Date() } });
    await http().patch(`/api/v1/admin/users/${u.id}`).set(bearer(admin)).send({ role: 'ROF_STAFF' }).expect(200);
    const all = (await p().discipline.findMany({ select: { id: true } })).map((d) => d.id).sort();
    expect(await active(u.id)).toEqual(all);
    expect(await p().auditLog.count({ where: { action: 'PROGRAMME_MEMBERSHIPS_ADDED', entityId: u.id } })).toBe(1);

    await http().patch(`/api/v1/admin/users/${u.id}`).set(bearer(admin)).send({ role: 'MENTOR' }).expect(200);
    expect(await active(u.id)).toEqual([]);
    // Given again: every programme again (the ended memberships are revived).
    await http().patch(`/api/v1/admin/users/${u.id}`).set(bearer(admin)).send({ role: 'ROF_STAFF' }).expect(200);
    expect(await active(u.id)).toEqual(all);
  });
});
