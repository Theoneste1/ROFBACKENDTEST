/**
 * Owner 2026-12-23: "when I archive the user, it should not appear anywhere, unless I go to check in the archived users."
 * An archived student leaves the people lists and counts — communication group members (and the member count),
 * programme members, the school's student list, the dashboard and the students report — and comes back when the
 * account is restored.
 */
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

describe('Archived accounts appear nowhere (e2e)', () => {
  let ctx: TestContext;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  let admin = '', sj2 = '', groupId = '', maths = '', schoolId = '';
  const archived = () => ctx.ids.studentJunior;

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    sj2 = await login(ctx, 'student.j2');
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    schoolId = (await p().user.findUniqueOrThrow({ where: { id: archived() }, select: { schoolId: true } })).schoolId!;
    groupId = (await p().communicationGroup.create({ data: {
      name: 'Archived check', members: { create: [{ userId: archived() }, { userId: ctx.ids.studentJunior2 }, { userId: ctx.ids.admin, role: 'ADMIN' }] },
    } })).id;
    for (const userId of [archived(), ctx.ids.studentJunior2]) {
      await p().programmeMembership.upsert({ where: { userId_disciplineId: { userId, disciplineId: maths } }, create: { userId, disciplineId: maths, source: 'MANUAL' }, update: { isActive: true } });
    }
  });
  afterAll(async () => {
    await p().user.update({ where: { id: archived() }, data: { accountStatus: 'ACTIVE' } }).catch(() => undefined);
    await ctx?.app.close();
  });

  /** What each list shows for the student: [in group members, group member count, in programme, in school list, dashboard total, in students report]. */
  async function seen() {
    const members = (await http().get(`/api/v1/communication-groups/${groupId}/members`).query({ limit: 100 }).set(bearer(sj2)).expect(200)).body;
    const groups = (await http().get('/api/v1/communication-groups').query({ scope: 'mine' }).set(bearer(sj2)).expect(200)).body.data;
    const programme = (await http().get(`/api/v1/admin/programmes/${maths}/members`).query({ role: 'STUDENT', limit: 100 }).set(bearer(admin)).expect(200)).body.data;
    const school = (await http().get(`/api/v1/admin/schools/${schoolId}/students`).query({ limit: 100 }).set(bearer(admin)).expect(200)).body.data;
    const dash = (await http().get('/api/v1/admin/dashboard').query({ academicYearId: 'all' }).set(bearer(admin)).expect(200)).body;
    const report = (await http().get('/api/v1/admin/reports/students').query({ academicYearId: 'all', limit: 100 }).set(bearer(admin)).expect(200)).body.data;
    const id = archived();
    return {
      groupMember: members.data.some((m: any) => m.id === id || m.userId === id),
      groupCount: groups.find((g: any) => g.id === groupId).memberCount as number,
      memberTotal: members.meta.total as number,
      programme: programme.some((m: any) => (m.user?.id ?? m.id ?? m.userId) === id),
      school: school.some((s: any) => s.id === id),
      dashboardTotal: dash.students.total as number,
      report: report.some((s: any) => s.id === id),
    };
  }

  it('hides an archived student everywhere and shows them again when restored', async () => {
    const before = await seen();
    expect(before).toMatchObject({ groupMember: true, programme: true, school: true, report: true });
    expect(before.groupCount).toBe(before.memberTotal);

    await p().user.update({ where: { id: archived() }, data: { accountStatus: 'ARCHIVED' } });
    const after = await seen();
    expect(after).toMatchObject({ groupMember: false, programme: false, school: false, report: false });
    expect(after.groupCount).toBe(before.groupCount - 1);
    expect(after.memberTotal).toBe(before.memberTotal - 1);
    expect(after.dashboardTotal).toBe(before.dashboardTotal - 1);

    await p().user.update({ where: { id: archived() }, data: { accountStatus: 'ACTIVE' } });
    expect(await seen()).toEqual(before);
  });
});
