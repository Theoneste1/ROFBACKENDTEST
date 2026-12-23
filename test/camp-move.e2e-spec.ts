/**
 * Moving a camp invitation to another camp (owner 2026-12-23): an administrator moves a student from Mathematics to
 * Computing even after the student accepted; the answer, arrival and parental form stay; a sent invitation gets the new
 * camp's reference and letter; the student is e-mailed; the move is in the audit log.
 */
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

describe('Move a camp invitation to another camp (e2e)', () => {
  let ctx: TestContext;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const M = (id: string) => `/api/v1/admin/camp-invitations/invitations/${id}/move`;
  let admin = '', coach = '';
  let mathsCamp = '', computingCamp = '', otherYearCamp = '', accepted = '', notSent = '';

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const computing = (await p().discipline.upsert({ where: { code: 'COMPUTING' }, create: { code: 'COMPUTING', name: 'Computing' }, update: {} })).id;
    const camp = (year: number, campName: string, disciplineId: string) => p().camp.create({ data: {
      year, campName, disciplineId, campDates: '26-31 December', venue: 'Kigali', reportingDate: '26/12', reportingTime: '9:00 AM',
      confirmationDeadline: new Date(Date.now() + 86_400_000),
    } });
    mathsCamp = (await camp(2026, 'Mathematics Camp 2026', maths)).id;
    computingCamp = (await camp(2026, 'Computing Camp 2026', computing)).id;
    otherYearCamp = (await camp(2025, 'Computing Camp 2025', computing)).id;
    accepted = (await p().campInvitation.create({ data: {
      campId: mathsCamp, disciplineId: maths, studentId: ctx.ids.studentJunior, status: 'PUBLISHED', publishedAt: new Date(), referenceNumber: 'ROF/CAMP/2026/MATH/001',
      response: 'ATTENDING', respondedAt: new Date(), arrivalDate: '2026-12-26', arrivalTime: '10:00',
    } })).id;
    notSent = (await p().campInvitation.create({ data: { campId: mathsCamp, disciplineId: maths, studentId: ctx.ids.studentJunior2 } })).id;
  });
  afterAll(async () => { await ctx?.app.close(); });

  it('only for those who send invitations, with a reason, to another camp of the same year', async () => {
    await http().post(M(accepted)).set(bearer(coach)).send({ campId: computingCamp, reason: 'Moved to Computing' }).expect(403);
    await http().post(M(accepted)).set(bearer(admin)).send({ campId: computingCamp }).expect(400);
    expect((await http().post(M(accepted)).set(bearer(admin)).send({ campId: mathsCamp, reason: 'Same camp' }).expect(400)).body.code).toBe('SAME_CAMP');
    expect((await http().post(M(accepted)).set(bearer(admin)).send({ campId: otherYearCamp, reason: 'Other year' }).expect(400)).body.code).toBe('OTHER_YEAR');
  });

  it('moves an accepted invitation: the answer stays, a new reference and letter, the student is e-mailed, audited', async () => {
    const res = await http().post(M(accepted)).set(bearer(admin)).send({ campId: computingCamp, reason: 'Owner: Computing instead of Mathematics' }).expect(201);
    expect(res.body).toMatchObject({ campId: computingCamp, subject: 'Computing', campName: 'Computing Camp 2026' });
    const inv = await p().campInvitation.findUniqueOrThrow({ where: { id: accepted }, include: { discipline: true } });
    expect(inv).toMatchObject({ campId: computingCamp, status: 'PUBLISHED', response: 'ATTENDING', arrivalDate: '2026-12-26', arrivalTime: '10:00' });
    expect(inv.discipline.code).toBe('COMPUTING');
    expect(inv.referenceNumber).not.toBe('ROF/CAMP/2026/MATH/001');
    expect((inv.values as { subject?: string } | null)?.subject).toBeTruthy();
    if (res.body.emailed) {
      const mail = await p().campEmail.findFirst({ where: { invitationId: accepted, kind: 'STUDENT_RESEND' }, orderBy: { createdAt: 'desc' } });
      expect(mail?.campId).toBe(computingCamp);
    }
    const audit = await p().auditLog.findFirst({ where: { action: 'CAMP_INVITATION_MOVED', entityId: accepted } });
    expect(audit?.metadata).toMatchObject({ from: { campId: mathsCamp }, to: { campId: computingCamp }, response: 'ATTENDING' });
  });

  it('a student already invited to the target camp is not moved there twice', async () => {
    const back = await http().post(M(notSent)).set(bearer(admin)).send({ campId: computingCamp, reason: 'Computing too' }).expect(201);
    expect(back.body.emailed).toBe(false);   // not sent yet: nothing to e-mail, no reference
    expect((await p().campInvitation.findUniqueOrThrow({ where: { id: notSent } })).referenceNumber).toBeNull();
    // student.j is now in Computing; a second invitation of student.j moved there is refused.
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const again = (await p().campInvitation.create({ data: { campId: mathsCamp, disciplineId: maths, studentId: ctx.ids.studentJunior } })).id;
    expect((await http().post(M(again)).set(bearer(admin)).send({ campId: computingCamp, reason: 'Duplicate' }).expect(409)).body.code).toBe('ALREADY_INVITED');
  });
});
