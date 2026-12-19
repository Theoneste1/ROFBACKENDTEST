import { createTestApp, type TestContext } from './helpers.js';

/**
 * The one public registration page (/register, owner 2026-12-17) lets a person choose Student, Teacher or Coach; the
 * choice only decides which of the three existing forms is shown. Each form has its own endpoint, and the endpoint —
 * never the request — decides what is created: POST /auth/register/student a STUDENT account, POST
 * /auth/register/teacher a Teacher application (or, for a listed school, a TEACHER account), POST /mentor-requests a
 * coach application (a MENTOR account only once approved). A role, or any other account field, sent with a request is
 * refused before anything is stored, so changing the request in the browser can never create another kind of account.
 */
describe('Public registration: the role is never taken from the request (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  const counts = async () => ({
    users:   await ctx.prisma.user.count(),
    teacher: await ctx.prisma.teacherApplication.count(),
    coach:   await ctx.prisma.mentorRequest.count(),
  });

  const ENDPOINTS: Array<[string, Record<string, unknown>]> = [
    ['/api/v1/auth/register/student', {
      firstName: 'Role', lastName: 'Probe', username: 'role.probe.s', email: 'role.probe.s@example.com', password: 'Secret123',
      dateOfBirth: '2010-05-01', gender: 'FEMALE', homeCountry: 'UG', guardianPhone: '0722000111', gradeLevel: 'S4',
    }],
    ['/api/v1/auth/register/teacher', {
      firstName: 'Role', lastName: 'Probe', username: 'role.probe.t', email: 'role.probe.t@example.com', password: 'Secret123', phone: '0788123456',
    }],
    ['/api/v1/mentor-requests', {
      firstName: 'Role', lastName: 'Probe', username: 'role.probe.c', email: 'role.probe.c@example.com', password: 'Secret123',
    }],
  ];

  for (const [path, body] of ENDPOINTS) {
    for (const extra of [{ role: 'SUPER_ADMIN' }, { role: 'ADMIN' }, { role: 'HEAD_COACH' }, { isApproved: true }, { accountStatus: 'ACTIVE' }]) {
      it(`${path} with ${JSON.stringify(extra)}: refused, nothing stored`, async () => {
        const before = await counts();
        const res = await ctx.http().post(path).send({ ...body, ...extra }).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details).toContain(`property ${Object.keys(extra)[0]} should not exist`);
        expect(await counts()).toEqual(before);
      });
    }
  }
});
