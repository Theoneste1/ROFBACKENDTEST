/**
 * The public December Camp list (owner 2026-12-22), end to end: no sign-in; one line per SENT invitation of the year;
 * never the username, e-mail, phones, guardian, notes or a draft; the arrival only for a student who will attend;
 * the picture only when the student shows it to students (otherwise 404 and no link).
 */
import { PublicCampListService } from '../src/camp-invitations/public-camp-list.service.js';
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describe('Public December Camp list (e2e)', () => {
  let ctx: TestContext;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const L = '/api/v1/public/camp-list';
  let attending = '', pending = '', draft = '';

  beforeAll(async () => {
    ctx = await createTestApp();
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const camp = await p().camp.create({ data: {
      year: 2026, campName: 'December Camp 2026', disciplineId: maths, campDates: '26-31 December 2026', venue: 'Kigali',
      reportingDate: '26/12/2026', reportingTime: '9:00 AM', confirmationDeadline: new Date(Date.now() + 86_400_000),
    } });
    const base = { campId: camp.id, disciplineId: maths, status: 'PUBLISHED' as const, publishedAt: new Date() };
    attending = (await p().campInvitation.create({ data: { ...base, studentId: ctx.ids.studentJunior, referenceNumber: 'PCL/1', response: 'ATTENDING',
      respondedAt: new Date(), arrivalDate: '2026-12-26', arrivalTime: '10:00', guardianName: 'Marie', guardianPhone: '+250788000003', contactPhone: '+250788000004', notes: 'private' } })).id;
    pending = (await p().campInvitation.create({ data: { ...base, studentId: ctx.ids.studentJunior2, referenceNumber: 'PCL/2' } })).id;
    draft = (await p().campInvitation.create({ data: { campId: camp.id, disciplineId: maths, studentId: ctx.ids.studentSenior } })).id;
    // student.j has a picture; at first it is shown to staff only (the default).
    const sj = await login(ctx, 'student.j');
    await http().put('/api/v1/me/avatar').set(bearer(sj)).attach('file', PNG, 'me.png').expect(200);
  });
  afterAll(async () => { await ctx?.app.close(); });

  const fresh = () => (ctx.app.get(PublicCampListService) as unknown as { cache: Map<number, unknown> }).cache.clear();

  it('lists the sent invitations without signing in, with the public fields only', async () => {
    fresh();
    const res = await http().get(L).query({ year: 2026 }).expect(200);
    expect(res.body.year).toBe(2026);
    const ids = res.body.students.map((s: any) => s.id);
    expect(ids).toEqual(expect.arrayContaining([attending, pending]));
    expect(ids).not.toContain(draft);
    const a = res.body.students.find((s: any) => s.id === attending);
    expect(a).toMatchObject({ subject: 'Mathematics', response: 'ATTENDING', arrivalDate: '2026-12-26', arrivalTime: '10:00', pictureUrl: null });
    expect(Object.keys(a).sort()).toEqual(['arrivalDate', 'arrivalPeriod', 'arrivalTime', 'gender', 'gradeLevel', 'id',
      'pictureUrl', 'response', 'schoolName', 'studentName', 'subject']);
    expect(JSON.stringify(res.body)).not.toMatch(/username|@|\+2507|Marie|private|Junior|Senior|parental|consent/i);
    const pend = res.body.students.find((s: any) => s.id === pending);
    expect(pend).toMatchObject({ response: 'PENDING', arrivalDate: null, arrivalTime: null });
    // Another year: nothing.
    expect((await http().get(L).query({ year: 2025 }).expect(200)).body.students).toEqual([]);
    await http().get(L).query({ year: 'x' }).expect(400);
  });

  it('the picture only when the student shows it to students', async () => {
    await http().get(`${L}/pictures/${attending}`).expect(404);   // staff only (default)
    await p().studentProfileSettings.upsert({ where: { userId: ctx.ids.studentJunior }, create: { userId: ctx.ids.studentJunior, showPicture: 'STUDENTS' }, update: { showPicture: 'STUDENTS' } });
    fresh();
    const a = (await http().get(L).query({ year: 2026 }).expect(200)).body.students.find((s: any) => s.id === attending);
    expect(a.pictureUrl).toMatch(new RegExp(`^/api/v1/public/camp-list/pictures/${attending}\\?v=`));
    const pic = await http().get(`${L}/pictures/${attending}`).expect(200);
    expect(pic.headers['content-type']).toMatch(/^image\/png/);
    expect(pic.headers['cache-control']).toBe('public, max-age=300');
    await http().get(`${L}/pictures/${pending}`).expect(404);      // no picture
    await http().get(`${L}/pictures/${draft}`).expect(404);        // not sent
    await http().get(`${L}/pictures/00000000-0000-4000-8000-000000000000`).expect(404);
    await http().get(`${L}/pictures/not-a-uuid`).expect(400);
  });

  it('not a student who said they are not coming, nor an archived account (owner 2026-12-23)', async () => {
    const ids = async () => { fresh(); return (await http().get(L).query({ year: 2026 }).expect(200)).body.students.map((s: any) => s.id); };
    // Not coming: off the public list (and no picture).
    await p().campInvitation.update({ where: { id: pending }, data: { response: 'DECLINED', respondedAt: new Date() } });
    expect(await ids()).not.toContain(pending);
    await http().get(`${L}/pictures/${pending}`).expect(404);
    await p().campInvitation.update({ where: { id: pending }, data: { response: 'PENDING', respondedAt: null } });
    expect(await ids()).toContain(pending);
    // Archived: off the public list and off the staff list; back when the account is restored.
    const admin = await login(ctx, 'admin');
    const staff = async () => (await http().get('/api/v1/admin/camp-invitations/invitations').query({ limit: 200 }).set(bearer(admin)).expect(200)).body.invitations.map((r: any) => r.id);
    expect(await staff()).toContain(attending);
    await p().user.update({ where: { id: ctx.ids.studentJunior }, data: { accountStatus: 'ARCHIVED' } });
    try {
      expect(await ids()).not.toContain(attending);
      await http().get(`${L}/pictures/${attending}`).expect(404);
      expect(await staff()).not.toContain(attending);
    } finally {
      await p().user.update({ where: { id: ctx.ids.studentJunior }, data: { accountStatus: 'ACTIVE' } });
    }
    expect(await ids()).toContain(attending);
  });
});
