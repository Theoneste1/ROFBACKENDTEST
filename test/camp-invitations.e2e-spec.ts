/**
 * Olympiad Camp Invitations (owner 2026-12-06), end to end. No real e-mail: deliveries are only queued in the outbox.
 *
 *  - The Super Admin manages (template, letterhead, camp details, who may send) and sends; nobody else by default.
 *  - Sending access is granted to chosen people (an Administrator, ROF Staff, a Head Coach — never a Coach); revocable.
 *  - Preview, send (student + the school's PRIMARY coordinator copy; warning and student only when there is none),
 *    never twice, retry only failed e-mails, resend with a new link.
 *  - The private link: the invitation, the letter (PDF), the answer; "I will attend" confirms THAT paper's camp
 *    selection (another subject untouched); a later decline restores SELECTED; closed after the deadline.
 */
import { randomUUID } from 'crypto';
import { PDFDocument } from 'pdf-lib';

import { DEFAULT_LETTERHEAD_PDF_BASE64 } from '../src/camp-invitations/default-letterhead.js';
import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

describe('Olympiad Camp Invitations (e2e)', () => {
  let ctx: TestContext;
  let sa: string, admin: string, coach: string;
  let maths: string, physics: string;
  const subs: Record<string, string> = {};   // studentId → maths submission id
  let physicsSubJ: string;
  /** The camp ("Olympiad December Camp 2026": every subject together), created by the camps test. */
  let camp = '';
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const A = '/api/v1/admin/camp-invitations';
  const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };
  const tokenFromDelivery = async (deliveryId: string) => {
    const d = await p().emailDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    // The code is in the link's fragment (#token=…), which browsers never send to a server.
    const m = /\/camp\/confirm#token=([A-Za-z0-9_-]{43})/.exec(d.body ?? '');
    if (!m) throw new Error('no confirmation link in the e-mail');
    return m[1];
  };

  // The private link code travels in request bodies only (SEC-05).
  const RESPOND = '/api/v1/camp-invitations/respond';
  const view = (token: string) => http().post(`${RESPOND}/view`).send({ token });
  const letter = (token: string) => http().post(`${RESPOND}/letter`).send({ token });
  const answer = (token: string, body: object) => http().post(`${RESPOND}/answer`).send({ token, ...body });

  async function selectedPaper(title: string, disciplineId: string, students: [string, string][]) {
    const res = await http().post('/api/v1/admin/tests').set(bearer(admin)).send({
      title, subjectId: disciplineId, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: 10,
      questions: [{ prompt: 'Q1', maxMarks: 10 }],
    }).expect(201);
    const testId = res.body.id;
    await http().put(`/api/v1/admin/tests/${testId}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`/api/v1/admin/tests/${testId}/publish`).set(bearer(admin)).expect(200);
    const out: Record<string, string> = {};
    for (const [username, studentId] of students) {
      const t = await login(ctx, username);
      await http().post(`/api/v1/me/tests/${testId}/submission`).set(bearer(t)).send({ clientKey: randomUUID(), typedAnswer: 'answers' }).expect(201);
      const sub = await p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
      await p().submissionCampSelection.create({ data: { submissionId: sub.id, status: 'SELECTED', selectionDate: new Date() } });
      out[studentId] = sub.id;
    }
    return out;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    await p().user.create({ data: { username: 'ci.sa', firstName: 'Camp', lastName: 'Super', email: 'ci.sa@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    sa = await login(ctx, 'ci.sa');
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS', name: 'Physics' } })).id;
    // The school of student.j and student.j2 has a PRIMARY coordinator; student.s moves to a school without one.
    const school = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { schoolId: true } });
    const teacher = await p().user.create({ data: { username: 'ci.coord', firstName: 'Jean', lastName: 'Coordinator', email: 'ci.coord@test.local', role: 'TEACHER', passwordHash: hash, activatedAt: new Date() } });
    await p().teacherSchoolAssignment.create({ data: { teacherId: teacher.id, schoolId: school.schoolId!, role: 'PRIMARY' } });
    const lonely = await p().school.create({ data: { name: 'No Coordinator School', location: 'Huye' } });
    await p().user.update({ where: { id: ctx.ids.studentSenior }, data: { schoolId: lonely.id } });
    Object.assign(subs, await selectedPaper('Maths Final', maths, [['student.j', ctx.ids.studentJunior], ['student.j2', ctx.ids.studentJunior2], ['student.s', ctx.ids.studentSenior]]));
    physicsSubJ = (await selectedPaper('Physics Final', physics, [['student.j', ctx.ids.studentJunior]]))[ctx.ids.studentJunior];
  }, 180_000);
  afterAll(async () => { await ctx?.app.close(); });

  it('permissions: the Super Admin manages and sends; Administrators and Coaches have neither by default', async () => {
    expect((await http().get('/api/v1').expect(200)).body.capabilities.features).toContain('campInvitations');
    await http().get(`${A}/template`).set(bearer(sa)).expect(200);
    expect((await http().get(`${A}/candidates`).query({ campId: randomUUID() }).set(bearer(sa))).status).toBe(404);   // no such camp
    for (const t of [admin, coach]) {
      expect((await http().get(`${A}/template`).set(bearer(t))).status).toBe(403);
      expect((await http().get(`${A}/candidates`).query({ campId: randomUUID() }).set(bearer(t))).status).toBe(403);
      expect((await http().post(`${A}/send`).set(bearer(t)).send({ campId: randomUUID(), disciplineId: maths, studentIds: [ctx.ids.studentJunior] })).status).toBe(403);
    }
  });

  it('the template: validated, saved (who and when, audited), restored to the default', async () => {
    const t = (await http().get(`${A}/template`).set(bearer(sa)).expect(200)).body;
    expect(t).toMatchObject({ isDefault: true, createdBy: null });
    expect(t.subject).toContain('{{subject}}');
    expect(t.placeholders.map((x: any) => x.key)).toEqual(expect.arrayContaining(['student_name', 'school_name', 'confirmation_link', 'confirmation_deadline']));
    expect(await code(http().put(`${A}/template`).set(bearer(sa)).send({ subject: 'Hi {{subject}}', body: 'x {{confirmation_link}} {{bogus}}' }))).toEqual([400, 'INVALID_CAMP_TEMPLATE']);
    expect(await code(http().put(`${A}/template`).set(bearer(sa)).send({ subject: 'Hi {{subject}}', body: 'no link' }))).toEqual([400, 'INVALID_CAMP_TEMPLATE']);
    const saved = (await http().put(`${A}/template`).set(bearer(sa)).send({ subject: t.subject, body: `${t.body}\n\nP.S. Bring your calculator.` }).expect(200)).body;
    expect(saved).toMatchObject({ isDefault: false, createdBy: 'Camp Super', updatedBy: 'Camp Super' });
    expect(await p().auditLog.count({ where: { action: 'CAMP_TEMPLATE_UPDATED' } })).toBe(1);
    const restored = (await http().delete(`${A}/template`).set(bearer(sa)).expect(200)).body;
    expect(restored.isDefault).toBe(true);
    expect(await p().auditLog.count({ where: { action: 'CAMP_TEMPLATE_RESTORED' } })).toBe(1);
  });

  it('the letterhead: the official one by default (byte for byte); a replacement must be a one-page PDF; restorable', async () => {
    const official = Buffer.from(DEFAULT_LETTERHEAD_PDF_BASE64, 'base64');
    const got = await http().get(`${A}/letterhead`).set(bearer(sa)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(Buffer.compare(got.body, official)).toBe(0);
    const two = await PDFDocument.create(); two.addPage(); two.addPage();
    expect(await code(http().put(`${A}/letterhead`).set(bearer(sa)).attach('file', Buffer.from(await two.save()), 'two.pdf'))).toEqual([400, 'INVALID_LETTERHEAD']);
    const one = await PDFDocument.create(); one.addPage([595, 842]);
    const replaced = (await http().put(`${A}/letterhead`).set(bearer(sa)).attach('file', Buffer.from(await one.save()), 'new heading.pdf').expect(200)).body;
    expect(replaced.letterhead).toMatchObject({ isDefault: false, name: 'new heading.pdf', updatedBy: 'Camp Super' });
    const back = (await http().delete(`${A}/letterhead`).set(bearer(sa)).expect(200)).body;
    expect(back.letterhead.isDefault).toBe(true);
    expect(await p().auditLog.count({ where: { action: { in: ['CAMP_LETTERHEAD_REPLACED', 'CAMP_LETTERHEAD_RESTORED'] } } })).toBe(2);
  });

  it('camps (owner 2026-12-10): one camp for every subject — created, changed, listed; deleted only without invitations', async () => {
    expect(await code(http().post(`${A}/send`).set(bearer(sa)).send({ campId: randomUUID(), disciplineId: maths, studentIds: [ctx.ids.studentJunior] }))).toEqual([404, 'NOT_FOUND']);
    const details = {
      year: 2026, campName: 'Olympiad December Camp 2026', campDates: '20/12/2026 to 27/12/2026', venue: 'EXCELLA SCHOOL, Kigali',
      reportingDate: '20/12/2026', reportingTime: '11:00 AM', confirmationDeadline: minutes(60 * 24 * 3),
    };
    expect(await code(http().post(`${A}/camps`).set(bearer(sa)).send({ ...details, venue: '' }))).toEqual([400, 'VALIDATION_FAILED']);
    camp = (await http().post(`${A}/camps`).set(bearer(sa)).send({ ...details, campName: 'Draft camp' }).expect(201)).body.id;
    const saved = (await http().put(`${A}/camps/${camp}`).set(bearer(sa)).send(details).expect(200)).body;
    expect(saved).toMatchObject({ id: camp, campName: 'Olympiad December Camp 2026', referencePrefix: 'ROF/CAMP' });
    const spare = (await http().post(`${A}/camps`).set(bearer(sa)).send({ ...details, campName: 'Spare camp' }).expect(201)).body.id;
    expect((await http().get(`${A}/camps`).set(bearer(sa)).expect(200)).body.map((c: any) => [c.campName, c.invited, c.open])).toEqual(
      expect.arrayContaining([['Olympiad December Camp 2026', 0, true], ['Spare camp', 0, true]]),
    );
    expect((await http().delete(`${A}/camps/${spare}`).set(bearer(sa)).expect(200)).body).toEqual({ deleted: true });
    expect(await p().auditLog.count({ where: { action: 'CAMP_DETAILS_UPDATED' } })).toBe(4);
  });

  it('the students to tick: every active student, with filters, a page at a time', async () => {
    const all = (await http().get(`${A}/candidates`).query({ campId: camp, disciplineId: maths }).set(bearer(sa)).expect(200)).body;
    expect(all.camp).toMatchObject({ id: camp, open: true });
    const studentCount = await p().user.count({ where: { role: 'STUDENT', isActive: true } });
    expect(all.total).toBe(studentCount);
    expect(all.students.every((s: any) => s.studentId !== ctx.ids.admin)).toBe(true);   // students only
    // Selected on a paper of the chosen subject: the three Mathematics papers.
    const sel = (await http().get(`${A}/candidates`).query({ campId: camp, disciplineId: maths, selected: 'yes' }).set(bearer(sa)).expect(200)).body;
    expect(sel.students.map((s: any) => s.studentId).sort()).toEqual([ctx.ids.studentJunior, ctx.ids.studentJunior2, ctx.ids.studentSenior].sort());
    const j = sel.students.find((s: any) => s.studentId === ctx.ids.studentJunior);
    const s = sel.students.find((x: any) => x.studentId === ctx.ids.studentSenior);
    expect(j).toMatchObject({ hasEmail: true, coordinators: [{ name: 'Jean Coordinator', hasEmail: true }], invitation: null, selectedPapers: [{ test: 'Maths Final', status: 'SELECTED' }] });
    expect(s.coordinators).toEqual([]);
    // In Physics only student.j has a selected paper; "no" is everyone else.
    const phys = (await http().get(`${A}/candidates`).query({ campId: camp, disciplineId: physics, selected: 'yes' }).set(bearer(sa)).expect(200)).body;
    expect(phys.students.map((x: any) => x.studentId)).toEqual([ctx.ids.studentJunior]);
    const notPhys = (await http().get(`${A}/candidates`).query({ campId: camp, disciplineId: physics, selected: 'no' }).set(bearer(sa)).expect(200)).body;
    expect(notPhys.total).toBe(studentCount - 1);
    // Search and paging.
    const found = (await http().get(`${A}/candidates`).query({ campId: camp, search: 'No Coordinator School' }).set(bearer(sa)).expect(200)).body;
    expect(found.students.map((x: any) => x.studentId)).toEqual([ctx.ids.studentSenior]);
    const page = (await http().get(`${A}/candidates`).query({ campId: camp, limit: 1, page: 2 }).set(bearer(sa)).expect(200)).body;
    expect([page.page, page.limit, page.students.length]).toEqual([2, 1, 1]);
    expect(await code(http().get(`${A}/candidates`).query({ campId: camp, gender: 'OTHER' }).set(bearer(sa)))).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('preview: the subject follows the field; the coordinator copy; the warning when the school has none', async () => {
    const pj = (await http().get(`${A}/preview`).query({ campId: camp, disciplineId: maths, studentId: ctx.ids.studentJunior }).set(bearer(sa)).expect(200)).body;
    expect(pj.subject).toBe('Congratulations! You have been selected for the Mathematics Olympiad Camp');
    expect(pj.teacherCopies).toEqual([{ name: 'Jean Coordinator', email: 'ci.coord@test.local', kind: 'COORDINATOR' }]);
    expect(pj.emailText).toContain('Olympiad December Camp 2026');
    expect(pj.emailText).toContain('theoneste.sanzabarinda@aims.ac.rw');
    expect(pj.warnings).toEqual([]);
    const pp = (await http().get(`${A}/preview`).query({ campId: camp, disciplineId: physics, studentId: ctx.ids.studentJunior }).set(bearer(sa)).expect(200)).body;
    expect(pp.subject).toContain('Physics Olympiad Camp');
    const ps = (await http().get(`${A}/preview`).query({ campId: camp, disciplineId: maths, studentId: ctx.ids.studentSenior }).set(bearer(sa)).expect(200)).body;
    expect(ps.teacherCopies).toEqual([]);
    expect(ps.warnings.join(' ')).toContain('no active Olympiad coordinator (main teacher) and no school e-mail address');
    // "Cc: Head of School" (owner 2026-12-10): the school's own address — the primary one; removed ones never.
    const lonely = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentSenior }, select: { schoolId: true } })).schoolId!;
    await p().schoolContact.createMany({ data: [
      { schoolId: lonely, type: 'EMAIL', value: 'old@lonely.test', isPrimary: true, removedAt: new Date() },
      { schoolId: lonely, type: 'EMAIL', value: 'office@lonely.test' },
      { schoolId: lonely, type: 'EMAIL', value: 'head@lonely.test', isPrimary: true },
      { schoolId: lonely, type: 'PHONE', value: '+250788000009', isPrimary: true },
    ] });
    const ps2 = (await http().get(`${A}/preview`).query({ campId: camp, disciplineId: maths, studentId: ctx.ids.studentSenior }).set(bearer(sa)).expect(200)).body;
    expect(ps2.teacherCopies).toEqual([{ name: 'Head of No Coordinator School', email: 'head@lonely.test', kind: 'SCHOOL' }]);
    expect(ps2.warnings.join(' ')).toContain("the copy goes to the school's e-mail address only");
    const pdf = await http().get(`${A}/preview.pdf`).query({ campId: camp, disciplineId: maths, studentId: ctx.ids.studentJunior }).set(bearer(sa)).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(await code(http().get(`${A}/preview`).query({ campId: camp, disciplineId: maths, studentId: ctx.ids.admin }).set(bearer(sa)))).toEqual([404, 'NOT_A_STUDENT']);
    // Previews send nothing.
    expect(await p().campInvitation.count()).toBe(0);
  });

  it('sending access is granted to chosen people: an Administrator yes, a Coach never; the Administrator sends but cannot manage', async () => {
    const coachId = (await p().user.findUniqueOrThrow({ where: { username: 'mentor.j' } })).id;
    expect(await code(http().post(`${A}/senders`).set(bearer(sa)).send({ userId: coachId, reason: 'try' }))).toEqual([400, 'OVERRIDE_NOT_ALLOWED']);
    const list = (await http().post(`${A}/senders`).set(bearer(sa)).send({ userId: ctx.ids.admin, reason: 'December camp invitations' }).expect(201)).body;
    expect(list).toEqual([expect.objectContaining({ reason: 'December camp invitations', user: expect.objectContaining({ id: ctx.ids.admin }) })]);
    admin = await login(ctx, 'admin');
    await http().get(`${A}/candidates`).query({ campId: camp }).set(bearer(admin)).expect(200);
    await http().get(`${A}/options`).set(bearer(admin)).expect(200);
    // GET /me/permissions reports the grant (the frontend shows the menu from it); nothing else is added.
    const perms = (await http().get('/api/v1/me/permissions').set(bearer(admin)).expect(200)).body.permissions;
    expect(perms).toContain('campInvitations.send');
    expect(perms).not.toContain('campInvitations.manage');
    expect((await http().get(`${A}/template`).set(bearer(admin))).status).toBe(403);
    expect((await http().get(`${A}/senders`).set(bearer(admin))).status).toBe(403);
  });

  it('send: student + coordinator copy, or student only; references in order; never twice (audited, no e-mail address in the audit)', async () => {
    const r = (await http().post(`${A}/send`).set(bearer(admin)).send({ campId: camp, disciplineId: maths, studentIds: [ctx.ids.studentJunior, ctx.ids.studentSenior, ctx.ids.admin] }).expect(201)).body;
    expect(r.sent.map((x: any) => [x.referenceNumber, x.teacherCopies])).toEqual([['ROF/CAMP/2026/MATH/0001', 1], ['ROF/CAMP/2026/MATH/0002', 1]]);
    expect(r.skipped).toEqual([{ studentId: ctx.ids.admin, reason: 'NOT_A_STUDENT' }]);
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, disciplineId: maths } });
    const student = await p().emailDelivery.findUniqueOrThrow({ where: { id: inv.studentDeliveryId! } });
    const copy = await p().emailDelivery.findUniqueOrThrow({ where: { id: inv.teacherDeliveryIds[0] } });
    expect(student).toMatchObject({ recipientEmail: 'student.j@test.local', subject: 'Congratulations! You have been selected for the Mathematics Olympiad Camp' });
    expect(copy.recipientEmail).toBe('ci.coord@test.local');
    expect(copy.subject).toContain('Copy:');
    // The student's e-mail says where the invitation can always be found again.
    expect(student.body).toContain('/student/camp-invitations');
    // The school without a coordinator: the copy goes to the school's own address, for the Head of School.
    const sInv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentSenior, disciplineId: maths } });
    expect(sInv.teacherEmails).toEqual(['head@lonely.test']);
    const schoolCopy = await p().emailDelivery.findUniqueOrThrow({ where: { id: sInv.teacherDeliveryIds[0] } });
    expect(schoolCopy).toMatchObject({ recipientEmail: 'head@lonely.test', subject: expect.stringContaining('Copy:') });
    expect(schoolCopy.body).toContain('Dear Head of No Coordinator School,');
    expect(schoolCopy.html).toContain('Copy for the Head of School');
    // The in-app notification opens the student's portal page (in-app only: the e-mail is the invitation itself).
    const notes = await p().notification.findMany({ where: { userId: ctx.ids.studentJunior, type: 'camp.invitation.sent' } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ category: 'RESULTS', link: '/student/camp-invitations', title: 'You are invited to the Olympiad December Camp 2026' });
    expect(inv).toMatchObject({ campId: camp, disciplineId: maths, submissionId: subs[ctx.ids.studentJunior] });
    expect(notes[0].data).toMatchObject({ invitationId: inv.id, referenceNumber: 'ROF/CAMP/2026/MATH/0001' });
    expect(inv.tokenHash).toHaveLength(64);
    expect(student.body).not.toContain(inv.tokenHash);
    const audits = await p().auditLog.findMany({ where: { action: 'CAMP_INVITATION_SENT' } });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain('@test.local');
    // Again — for this subject or another one: one invitation per camp, nothing new.
    for (const d of [maths, physics]) {
      const again = (await http().post(`${A}/send`).set(bearer(admin)).send({ campId: camp, disciplineId: d, studentIds: [ctx.ids.studentJunior] }).expect(201)).body;
      expect(again).toEqual({ sent: [], skipped: [{ studentId: ctx.ids.studentJunior, reason: 'ALREADY_INVITED' }] });
    }
    expect(await p().campInvitation.count({ where: { campId: camp } })).toBe(2);
    expect(await p().emailDelivery.count({ where: { recipientEmail: 'student.j@test.local' } })).toBe(1);
    // Any student may be invited (owner 2026-12-10), with their own subject — student.j2 has no Physics paper at all.
    const anyone = (await http().post(`${A}/send`).set(bearer(admin)).send({ campId: camp, disciplineId: physics, studentIds: [ctx.ids.studentJunior2] }).expect(201)).body;
    expect(anyone.sent.map((x: any) => x.referenceNumber)).toEqual(['ROF/CAMP/2026/PHYS/0003']);
    expect(await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior2 } })).toMatchObject({ campId: camp, disciplineId: physics, submissionId: null });
    // A camp with invitations cannot be deleted.
    expect(await code(http().delete(`${A}/camps/${camp}`).set(bearer(sa)))).toEqual([409, 'CAMP_HAS_INVITATIONS']);
    // Another camp of the same year and prefix continues the reference numbers (never a second ROF/CAMP/2026/…/0001).
    const other = (await http().post(`${A}/camps`).set(bearer(sa)).send({
      year: 2026, campName: 'Olympiad April Camp 2026', campDates: 'April', venue: 'Huye', reportingDate: 'April', reportingTime: '09:00', confirmationDeadline: minutes(60 * 24 * 3),
    }).expect(201)).body.id;
    const second = (await http().post(`${A}/send`).set(bearer(admin)).send({ campId: other, disciplineId: physics, studentIds: [ctx.ids.studentJunior2] }).expect(201)).body;
    expect(second).toMatchObject({ sent: [{ referenceNumber: 'ROF/CAMP/2026/PHYS/0004' }], skipped: [] });
  });

  it("the private link: the invitation and the letter; 'I will attend' confirms THIS paper's selection only; a decline restores it", async () => {
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, disciplineId: maths } });
    const token = await tokenFromDelivery(inv.studentDeliveryId!);
    const shown = (await view(token).expect(200)).body;
    expect(shown).toMatchObject({ referenceNumber: 'ROF/CAMP/2026/MATH/0001', subject: 'Mathematics', open: true, answer: null, camp: { name: 'Olympiad December Camp 2026' } });
    const pdf = await letter(token).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await view('not-a-real-token')).status).toBe(404);
    expect((await view('A'.repeat(43))).status).toBe(404);
    expect((await view('')).status).toBe(400);
    // The code is never accepted in the URL any more.
    expect((await http().get(`${RESPOND}/${token}`)).status).toBe(404);

    expect(await code(answer(token, { attending: true }))).toEqual([400, 'INVALID_RESPONSE']);
    // Attending needs the parent's or guardian's name and phone (owner 2026-12-10).
    expect(await code(answer(token, { attending: true, arrivalDate: '2026-12-07', arrivalTime: '13:30', contactPhone: '+250788000001' }))).toEqual([400, 'INVALID_RESPONSE']);
    const yes = (await answer(token, { attending: true, arrivalDate: '2026-12-07', arrivalTime: '13:30', contactPhone: '+250788000001', guardianName: 'Marie', guardianPhone: '+250788000003' }).expect(201)).body;
    // The private link shows only the attendance and the arrival: never the phone numbers, the guardian or the notes ...
    expect(Object.keys(yes.answer).sort()).toEqual(['arrivalDate', 'arrivalTime', 'respondedAt', 'response']);
    expect(yes.answer).toMatchObject({ response: 'ATTENDING', arrivalDate: '2026-12-07', arrivalTime: '13:30' });
    expect(JSON.stringify((await view(token).expect(200)).body)).not.toMatch(/\+250788000001|\+250788000003|Marie|contactPhone|guardian/);
    // ... which are kept for the staff.
    expect(await p().campInvitation.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({ contactPhone: '+250788000001', guardianName: 'Marie', guardianPhone: '+250788000003' });
    const staff = (await http().get(`${A}/invitations`).query({ campId: camp }).set(bearer(sa)).expect(200)).body.invitations;
    expect(staff.find((i: any) => i.id === inv.id)).toMatchObject({ contactPhone: '+250788000001', guardianName: 'Marie', guardianPhone: '+250788000003', subject: 'Mathematics' });
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentJunior] } })).status).toBe('CONFIRMED');
    // The same student's Physics selection, and other students, are untouched.
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: physicsSubJ } })).status).toBe('SELECTED');
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentJunior2] } })).status).toBe('SELECTED');
    expect(await p().auditLog.count({ where: { action: 'CAMP_SELECTION_CHANGED', entityId: subs[ctx.ids.studentJunior] } })).toBe(1);

    const no = (await answer(token, { attending: false, notes: 'Family event' }).expect(201)).body;
    expect(no.answer).toMatchObject({ response: 'DECLINED', arrivalDate: null });
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentJunior] } })).status).toBe('SELECTED');
    const after = await p().campInvitation.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after).toMatchObject({ responseCount: 2, confirmedSelection: false, response: 'DECLINED' });
    expect(await p().auditLog.count({ where: { action: 'CAMP_INVITATION_ANSWERED', entityId: inv.id } })).toBe(2);
    expect(JSON.stringify(await p().auditLog.findMany({ where: { action: 'CAMP_INVITATION_ANSWERED' } }))).not.toContain('+250788000001');
  });

  it('a decline never changes a selection this invitation did not confirm', async () => {
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentSenior, disciplineId: maths } });
    await p().submissionCampSelection.update({ where: { submissionId: subs[ctx.ids.studentSenior] }, data: { status: 'CONFIRMED' } });   // confirmed by staff
    await answer(await tokenFromDelivery(inv.studentDeliveryId!), { attending: false }).expect(201);
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentSenior] } })).status).toBe('CONFIRMED');
  });

  it("the signed-in student's portal: their own invitations, the letter (PDF) and the same answer as the private link", async () => {
    const ME = '/api/v1/me/camp-invitations';
    const sj = await login(ctx, 'student.j');
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, disciplineId: maths } });
    const mine = (await http().get(ME).set(bearer(sj)).expect(200)).body;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: inv.id, referenceNumber: 'ROF/CAMP/2026/MATH/0001', subject: 'Mathematics', open: true, answer: { response: 'DECLINED' } });
    // The same view as the private link: never the phone numbers, the guardian or the notes.
    expect(JSON.stringify(mine)).not.toMatch(/contactPhone|guardian|notes|Family event/);
    const pdf = await http().get(`${ME}/${inv.id}/letter.pdf`).set(bearer(sj)).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    // Another student sees only their own invitation; staff have no portal list.
    const sj2 = await login(ctx, 'student.j2');
    const theirs = (await http().get(ME).set(bearer(sj2)).expect(200)).body;
    // Newest first: the April camp (another camp, the same student) and the December camp.
    expect(theirs.map((i: any) => [i.referenceNumber, i.subject])).toEqual([['ROF/CAMP/2026/PHYS/0004', 'Physics'], ['ROF/CAMP/2026/PHYS/0003', 'Physics']]);
    expect((await http().get(`${ME}/${inv.id}/letter.pdf`).set(bearer(sj2))).status).toBe(404);
    expect((await http().post(`${ME}/${inv.id}/answer`).set(bearer(sj2)).send({ attending: false })).status).toBe(404);
    expect((await http().get(ME).set(bearer(admin))).status).toBe(403);
    expect((await http().get(ME)).status).toBe(401);

    // The same rules as the private link.
    expect(await code(http().post(`${ME}/${inv.id}/answer`).set(bearer(sj)).send({ attending: true }))).toEqual([400, 'INVALID_RESPONSE']);
    const yes = (await http().post(`${ME}/${inv.id}/answer`).set(bearer(sj)).send({ attending: true, arrivalDate: '2026-12-07', arrivalTime: '15:00', guardianName: 'Marie', guardianPhone: '+250788000002' }).expect(201)).body;
    expect(yes).toMatchObject({ id: inv.id, answer: { response: 'ATTENDING', arrivalDate: '2026-12-07', arrivalTime: '15:00' } });
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentJunior] } })).status).toBe('CONFIRMED');
    const audit = await p().auditLog.findFirstOrThrow({ where: { action: 'CAMP_INVITATION_ANSWERED', entityId: inv.id }, orderBy: { createdAt: 'desc' } });
    expect(audit).toMatchObject({ actorId: ctx.ids.studentJunior, metadata: expect.objectContaining({ via: 'PORTAL', response: 'ATTENDING' }) });
    // The private link shows the answer given in the portal.
    expect((await view(await tokenFromDelivery(inv.studentDeliveryId!)).expect(200)).body.answer).toMatchObject({ response: 'ATTENDING', arrivalTime: '15:00' });

    const no = (await http().post(`${ME}/${inv.id}/answer`).set(bearer(sj)).send({ attending: false }).expect(201)).body;
    expect(no.answer).toMatchObject({ response: 'DECLINED', arrivalDate: null });
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentJunior] } })).status).toBe('SELECTED');

    // Invited without a selected paper: attending changes no selection (student.j2's Mathematics paper stays SELECTED).
    const j2 = theirs.find((i: any) => i.referenceNumber === 'ROF/CAMP/2026/PHYS/0003');
    await http().post(`${ME}/${j2.id}/answer`).set(bearer(sj2)).send({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '10:00', guardianName: 'Jeanne', guardianPhone: '+250788000004' }).expect(201);
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: subs[ctx.ids.studentJunior2] } })).status).toBe('SELECTED');
    const a2 = await p().auditLog.findFirstOrThrow({ where: { action: 'CAMP_INVITATION_ANSWERED', entityId: j2.id } });
    expect(a2.metadata).toMatchObject({ response: 'ATTENDING', campSelection: 'UNCHANGED' });
  });

  it("the camper's stream (owner 2026-12-10): set and cleared by a sender, audited, in the list and the CSV", async () => {
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, campId: camp } });
    expect((await http().patch(`${A}/invitations/${inv.id}`).set(bearer(admin)).send({ stream: '  Stream A ' }).expect(200)).body).toEqual({ id: inv.id, stream: 'Stream A' });
    expect((await http().patch(`${A}/invitations/${inv.id}`).set(bearer(coach)).send({ stream: 'B' })).status).toBe(403);
    expect(await code(http().patch(`${A}/invitations/${inv.id}`).set(bearer(admin)).send({ stream: 'x'.repeat(61) }))).toEqual([400, 'VALIDATION_FAILED']);
    const list = (await http().get(`${A}/invitations`).query({ campId: camp }).set(bearer(admin)).expect(200)).body.invitations;
    expect(list.find((i: any) => i.id === inv.id).stream).toBe('Stream A');
    expect(await p().auditLog.count({ where: { action: 'CAMP_INVITATION_UPDATED', entityId: inv.id } })).toBe(1);
    const s2 = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior2, campId: camp } });
    await http().patch(`${A}/invitations/${s2.id}`).set(bearer(admin)).send({ stream: '' }).expect(200);
    expect((await p().campInvitation.findUniqueOrThrow({ where: { id: s2.id } })).stream).toBeNull();
  });

  it('retry re-queues only failed e-mails; resend (with a reason) gives a new link and the old one stops working', async () => {
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, disciplineId: maths } });
    expect(await code(http().post(`${A}/invitations/${inv.id}/retry`).set(bearer(admin)))).toEqual([409, 'NOTHING_TO_RETRY']);
    await p().emailDelivery.update({ where: { id: inv.studentDeliveryId! }, data: { status: 'FAILED', errorMessage: 'bounced' } });
    expect((await http().post(`${A}/invitations/${inv.id}/retry`).set(bearer(admin)).expect(201)).body).toEqual({ retried: 1 });
    expect((await p().emailDelivery.findUniqueOrThrow({ where: { id: inv.studentDeliveryId! } })).status).toBe('PENDING');

    const oldToken = await tokenFromDelivery(inv.studentDeliveryId!);
    expect(await code(http().post(`${A}/invitations/${inv.id}/resend`).set(bearer(admin)).send({}))).toEqual([400, 'VALIDATION_FAILED']);
    await http().post(`${A}/invitations/${inv.id}/resend`).set(bearer(admin)).send({ reason: 'The student changed e-mail address' }).expect(201);
    const after = await p().campInvitation.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after).toMatchObject({ resendCount: 1, referenceNumber: inv.referenceNumber, response: 'DECLINED' });
    expect((await view(oldToken)).status).toBe(404);
    await view(await tokenFromDelivery(after.studentDeliveryId!)).expect(200);
    expect(await p().auditLog.count({ where: { action: 'CAMP_INVITATION_RESENT', entityId: inv.id } })).toBe(1);
    // A resend notifies the student in the portal again.
    expect(await p().notification.count({ where: { userId: ctx.ids.studentJunior, type: 'camp.invitation.sent' } })).toBe(2);
  });

  it('the list and the CSV (no spreadsheet formula); answers close after the deadline', async () => {
    const list = (await http().get(`${A}/invitations`).query({ campId: camp }).set(bearer(admin)).expect(200)).body;
    expect(list.invitations.map((i: any) => [i.referenceNumber, i.subject])).toEqual([
      ['ROF/CAMP/2026/MATH/0001', 'Mathematics'], ['ROF/CAMP/2026/MATH/0002', 'Mathematics'], ['ROF/CAMP/2026/PHYS/0003', 'Physics'],
    ]);
    expect(list.invitations[0]).toMatchObject({ studentName: expect.any(String), sentBy: expect.any(String), response: 'DECLINED' });
    await p().campInvitation.updateMany({ where: { studentId: ctx.ids.studentSenior }, data: { notes: '=HYPERLINK("x")' } });
    const csv = (await http().get(`${A}/invitations.csv`).query({ campId: camp }).set(bearer(admin)).expect(200)).text;
    expect(csv).toContain('ROF/CAMP/2026/MATH/0001');
    expect(csv).toContain('Stream A');
    expect(csv.split('\r\n')[0]).toContain('Subject,Stream');
    expect(csv).toContain(`'=HYPERLINK`);
    await http().get(`${A}/invitations/${list.invitations[0].id}/letter.pdf`).set(bearer(admin)).expect(200);

    await p().camp.update({ where: { id: camp }, data: { confirmationDeadline: new Date(Date.now() - 60_000) } });
    const inv = await p().campInvitation.findFirstOrThrow({ where: { studentId: ctx.ids.studentJunior, disciplineId: maths } });
    const token = await tokenFromDelivery(inv.studentDeliveryId!);
    expect((await view(token).expect(200)).body.open).toBe(false);
    expect(await code(answer(token, { attending: false }))).toEqual([409, 'RESPONSES_CLOSED']);
    expect(await code(http().post(`${A}/send`).set(bearer(admin)).send({ campId: camp, disciplineId: maths, studentIds: [ctx.ids.studentJunior2] }))).toEqual([409, 'CAMP_NOT_READY']);
  });

  it('revoking the access: the Administrator can no longer send', async () => {
    const [grant] = (await http().get(`${A}/senders`).set(bearer(sa)).expect(200)).body;
    expect((await http().delete(`${A}/senders/${grant.overrideId}`).set(bearer(sa)).expect(200)).body).toEqual([]);
    admin = await login(ctx, 'admin');
    expect((await http().get(`${A}/candidates`).query({ campId: camp }).set(bearer(admin))).status).toBe(403);
    expect((await http().get('/api/v1/me/permissions').set(bearer(admin)).expect(200)).body.permissions).not.toContain('campInvitations.send');
    expect((await http().get(`${A}/camps`).set(bearer(sa)).expect(200)).body.map((c: any) => [c.campName, c.invited, c.open])).toEqual(
      expect.arrayContaining([['Olympiad December Camp 2026', 3, false], ['Olympiad April Camp 2026', 1, true]]),
    );
    const opts = (await http().get(`${A}/options`).set(bearer(sa)).expect(200)).body;
    expect(opts.subjects.map((s: any) => s.subject)).toEqual(expect.arrayContaining(['Mathematics', 'Physics']));
    await http().post(`${A}/template/preview`).set(bearer(sa)).send({ campId: camp, disciplineId: physics }).expect(201);
  });
});
