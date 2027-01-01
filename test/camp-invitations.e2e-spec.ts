/**
 * December Camp management (owner 2026-12-06/10/11), end to end. No real e-mail: deliveries are only queued in the
 * outbox; the publication worker is driven by the test (WORKERS_ENABLED=false).
 *
 *  - Administrators manage and send by default (2026-12-11); Coaches, Students and Teachers never see the admin routes.
 *  - Camps (Physics December Camp; a camp for every subject with arrival periods); every active student listed with
 *    filters; assignment (drafts, several camps per student, never twice in one camp, the camp's subject enforced).
 *  - Review (by school, proposed school recipients), publication in the background: reference numbers, frozen
 *    letters, one e-mail per student, ONE e-mail per school and recipient, never twice.
 *  - Students confirm signed in (their own invitations only): exact time or arrival period, the parent's contacts, or a
 *    reason; the confirmation e-mail, the publisher's notice, the paper's camp selection.
 *  - School representatives (Teachers of the school): their school's students, letters and answers only; reminders.
 *  - Dashboard, list filters, history, retry, resend, reminders (never twice in 20 hours), corrections (audited), CSV,
 *    the deadline.
 */
import { randomUUID } from 'crypto';

import { CampLettersService } from '../src/camp-invitations/camp-letters.service.js';
import { CampInvitationsService } from '../src/camp-invitations/camp-invitations.service.js';
import { CampMailerService } from '../src/camp-invitations/camp-mailer.service.js';
import { CampNoticesService } from '../src/camp-invitations/camp-notices.service.js';
import { CampPublishWorker } from '../src/camp-invitations/camp-publish.worker.js';
import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

describe('December Camp management (e2e)', () => {
  let ctx: TestContext;
  let sa: string, admin: string, coach: string, teacher: string, sj: string, sj2: string;
  let maths: string, physics: string;
  let physicsCamp = '', mixedCamp = '';
  let jSchool = '', lonely = '';
  const subs: Record<string, string> = {};   // studentId → maths submission id
  let physicsSubJ: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const A = '/api/v1/admin/camp-invitations';
  const ME = '/api/v1/me/camp-invitations';
  const SCHOOL = '/api/v1/school/camp-invitations';
  const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };
  const drain = () => ctx.app.get(CampPublishWorker).drain();
  const inv = (studentId: string, campId: string) => p().campInvitation.findUniqueOrThrow({ where: { studentId_campId: { studentId, campId } } });
  const emails = (where: object) => p().campEmail.findMany({ where, orderBy: { createdAt: 'asc' } });
  const details = (over: object = {}) => ({
    year: 2026, campName: 'Physics December Camp 2026', disciplineId: physics, campDates: '20 – 27 December 2026', venue: 'EXCELLA SCHOOL, Kigali',
    reportingDate: 'Sunday, 20 December 2026', reportingTime: 'before 11:00 AM', arrivalInstructions: 'Come with a parent or guardian.',
    additionalInstructions: 'Bring bedsheets and blankets.', confirmationDeadline: minutes(60 * 24 * 3), signatoryName: 'Obed Nsanzimfura', signatoryTitle: 'Program Manager', ...over,
  });
  const parent = { guardianName: 'Marie', guardianPhone: '+250788000003' };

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
    // The school of student.j and student.j2 has a PRIMARY coordinator (a Teacher); student.s moves to a school without one.
    jSchool = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { schoolId: true } })).schoolId!;
    const t = await p().user.create({ data: { username: 'ci.coord', firstName: 'Jean', lastName: 'Coordinator', email: 'ci.coord@test.local', role: 'TEACHER', passwordHash: hash, activatedAt: new Date() } });
    await p().teacherSchoolAssignment.create({ data: { teacherId: t.id, schoolId: jSchool, role: 'PRIMARY' } });
    teacher = await login(ctx, 'ci.coord');
    lonely = (await p().school.create({ data: { name: 'No Coordinator School', location: 'Huye', district: 'Huye' } })).id;
    await p().user.update({ where: { id: ctx.ids.studentSenior }, data: { schoolId: lonely } });
    Object.assign(subs, await selectedPaper('Maths Final', maths, [['student.j', ctx.ids.studentJunior], ['student.j2', ctx.ids.studentJunior2], ['student.s', ctx.ids.studentSenior]]));
    physicsSubJ = (await selectedPaper('Physics Final', physics, [['student.j', ctx.ids.studentJunior]]))[ctx.ids.studentJunior];
    sj = await login(ctx, 'student.j');
    sj2 = await login(ctx, 'student.j2');
  }, 180_000);
  afterAll(async () => { await ctx?.app.close(); });

  it('permissions: Super Administrators and Administrators by default; never a Coach, a Student or a Teacher; the old private link is gone', async () => {
    expect((await http().get('/api/v1').expect(200)).body.capabilities.features).toEqual(expect.arrayContaining(['campInvitations', 'campManagement', 'studentCampInvitations']));
    for (const t of [sa, admin]) {
      await http().get(`${A}/template`).set(bearer(t)).expect(200);
      await http().get(`${A}/options`).set(bearer(t)).expect(200);
    }
    for (const t of [coach, sj, teacher]) {
      expect((await http().get(`${A}/options`).set(bearer(t))).status).toBe(403);
      expect((await http().post(`${A}/assignments`).set(bearer(t)).send({ campId: randomUUID(), studentIds: [ctx.ids.studentJunior] })).status).toBe(403);
    }
    expect((await http().get(`${A}/options`)).status).toBe(401);
    expect((await http().post('/api/v1/camp-invitations/respond/view').send({ token: 'x'.repeat(43) })).status).toBe(404);
    const perms = (await http().get('/api/v1/me/permissions').set(bearer(admin)).expect(200)).body.permissions;
    expect(perms).toEqual(expect.arrayContaining(['campInvitations.manage', 'campInvitations.send']));
  });

  it('the letter text: validated, saved (audited), restored; a sample letter', async () => {
    const t = (await http().get(`${A}/template`).set(bearer(sa)).expect(200)).body;
    expect(t).toMatchObject({ isDefault: true });
    expect(t.subject).toContain('{{camp_name}}');
    expect(await code(http().put(`${A}/template`).set(bearer(admin)).send({ subject: 'Hi', body: 'x {{bogus}}' }))).toEqual([400, 'INVALID_CAMP_TEMPLATE']);
    const saved = (await http().put(`${A}/template`).set(bearer(admin)).send({ subject: t.subject, body: `${t.body}\n\nPlease bring a calculator.` }).expect(200)).body;
    expect(saved).toMatchObject({ isDefault: false, updatedBy: expect.any(String) });
    expect((await http().delete(`${A}/template`).set(bearer(admin)).expect(200)).body.isDefault).toBe(true);
    expect(await p().auditLog.count({ where: { action: { in: ['CAMP_TEMPLATE_UPDATED', 'CAMP_TEMPLATE_RESTORED'] } } })).toBe(2);
    const sample = await http().post(`${A}/template/preview`).set(bearer(admin)).send({ disciplineId: physics }).expect(200);
    expect(sample.headers['content-type']).toContain('application/pdf');
  });

  it('camps: a subject camp and a camp for every subject with arrival periods; validation; deletion only when empty', async () => {
    expect(await code(http().post(`${A}/camps`).set(bearer(admin)).send(details({ venue: '' })))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await code(http().post(`${A}/camps`).set(bearer(admin)).send(details({ arrivalMode: 'PERIODS', arrivalPeriods: [] })))).toEqual([400, 'INVALID_CAMP']);
    physicsCamp = (await http().post(`${A}/camps`).set(bearer(admin)).send(details()).expect(201)).body.id;
    mixedCamp = (await http().post(`${A}/camps`).set(bearer(admin)).send(details({
      campName: 'Olympiad December Camp 2026', disciplineId: null, arrivalMode: 'PERIODS', arrivalPeriods: ['Morning (8:00–12:00)', 'Afternoon (12:00–17:00)', ' '],
    })).expect(201)).body.id;
    const spare = (await http().post(`${A}/camps`).set(bearer(admin)).send(details({ campName: 'Spare' })).expect(201)).body.id;
    await http().delete(`${A}/camps/${spare}`).set(bearer(admin)).expect(200);
    const camps = (await http().get(`${A}/camps`).set(bearer(admin)).expect(200)).body;
    expect(camps.map((c: any) => [c.campName, c.subject, c.arrivalMode, c.arrivalPeriods.length, c.selected]).sort()).toEqual([
      ['Olympiad December Camp 2026', null, 'PERIODS', 2, 0], ['Physics December Camp 2026', 'Physics', 'EXACT_TIME', 0, 0],
    ]);
  });

  it('the students to select: every active student, filtered; ids for "select all"; schools by name', async () => {
    const all = (await http().get(`${A}/candidates`).query({ campId: physicsCamp }).set(bearer(admin)).expect(200)).body;
    expect(all.total).toBe(await p().user.count({ where: { role: 'STUDENT', isActive: true } }));
    const sel = (await http().get(`${A}/candidates`).query({ campId: physicsCamp, disciplineId: physics, selected: 'yes' }).set(bearer(admin)).expect(200)).body;
    expect(sel.students.map((s: any) => s.studentId)).toEqual([ctx.ids.studentJunior]);
    expect(sel.students[0]).toMatchObject({ hasEmail: true, thisCamp: null });
    expect(sel.students[0].selectedPapers).toEqual(expect.arrayContaining([{ test: 'Physics Final', subject: 'Physics', status: 'SELECTED' }]));
    const school = (await http().get(`${A}/candidates`).query({ campId: physicsCamp, schoolId: lonely }).set(bearer(admin)).expect(200)).body;
    expect(school.students.map((s: any) => s.studentId)).toEqual([ctx.ids.studentSenior]);
    const ids = (await http().get(`${A}/candidates/ids`).query({ campId: physicsCamp, schoolId: jSchool }).set(bearer(admin)).expect(200)).body;
    expect(ids.ids).toEqual(expect.arrayContaining([ctx.ids.studentJunior, ctx.ids.studentJunior2]));
    expect((await http().get(`${A}/schools`).query({ search: 'No Coord' }).set(bearer(admin)).expect(200)).body).toEqual([{ id: lonely, name: 'No Coordinator School', district: 'Huye' }]);
    expect(await code(http().get(`${A}/candidates`).query({ campId: physicsCamp, gender: 'OTHER' }).set(bearer(admin)))).toEqual([400, 'VALIDATION_FAILED']);
  });

  it("assignment: drafts; never twice in a camp; several camps per student; the camp's subject enforced; removable before publication", async () => {
    const r = (await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: physicsCamp, studentIds: [ctx.ids.studentJunior, ctx.ids.studentSenior, ctx.ids.admin] }).expect(201)).body;
    expect(r).toEqual({ assigned: 2, alreadyInCamp: 0, notStudents: 1 });
    expect((await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: physicsCamp, studentIds: [ctx.ids.studentJunior] }).expect(201)).body).toEqual({ assigned: 0, alreadyInCamp: 1, notStudents: 0 });
    expect(await code(http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: physicsCamp, disciplineId: maths, studentIds: [ctx.ids.studentJunior2] }))).toEqual([400, 'SUBJECT_MISMATCH']);
    expect(await code(http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: mixedCamp, studentIds: [ctx.ids.studentJunior2] }))).toEqual([400, 'SUBJECT_REQUIRED']);
    expect((await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: mixedCamp, disciplineId: maths, studentIds: [ctx.ids.studentJunior, ctx.ids.studentJunior2] }).expect(201)).body.assigned).toBe(2);
    const jPhys = await inv(ctx.ids.studentJunior, physicsCamp);
    expect(jPhys).toMatchObject({ status: 'ASSIGNED', disciplineId: physics, schoolId: jSchool, submissionId: physicsSubJ, referenceNumber: null });
    expect((await inv(ctx.ids.studentJunior2, mixedCamp)).submissionId).toBe(subs[ctx.ids.studentJunior2]);
    // A draft is invisible to the student and to the school.
    expect((await http().get(ME).set(bearer(sj)).expect(200)).body).toEqual([]);
    expect((await http().get(SCHOOL).set(bearer(teacher)).expect(200)).body.invitations).toEqual([]);
    // Taken out before publication.
    expect((await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: physicsCamp, studentIds: [ctx.ids.studentJunior2] }).expect(201)).body.assigned).toBe(1);
    await http().delete(`${A}/assignments/${(await inv(ctx.ids.studentJunior2, physicsCamp)).id}`).set(bearer(admin)).expect(200);
    expect(await p().campInvitation.count({ where: { campId: physicsCamp } })).toBe(2);
    // The subject of a camp with campers cannot change; the camp cannot be deleted.
    expect(await code(http().put(`${A}/camps/${physicsCamp}`).set(bearer(admin)).send(details({ disciplineId: maths })))).toEqual([409, 'CAMP_HAS_INVITATIONS']);
    expect(await code(http().delete(`${A}/camps/${physicsCamp}`).set(bearer(admin)))).toEqual([409, 'CAMP_HAS_INVITATIONS']);
    // A draft letter follows the camp's current details.
    const draft = await http().get(`${A}/invitations/${jPhys.id}/letter.pdf`).set(bearer(admin)).expect(200);
    expect(draft.headers['content-type']).toContain('application/pdf');
  });

  it('review: by school, the proposed school recipients and the warnings', async () => {
    const r = (await http().get(`${A}/review`).query({ campId: physicsCamp }).set(bearer(admin)).expect(200)).body;
    expect(r).toMatchObject({ total: 2, withoutEmail: 0, schoolsWithoutRecipient: 1 });
    const j = r.schools.find((s: any) => s.schoolId === jSchool);
    expect(j.recipients).toEqual([{ email: 'ci.coord@test.local', label: 'Jean Coordinator (Olympiad coordinator)' }]);
    expect(j.students.map((s: any) => s.subject)).toEqual(['Physics']);
    // The school's own address (primary; never a removed one or a phone).
    await p().schoolContact.createMany({ data: [
      { schoolId: lonely, type: 'EMAIL', value: 'old@lonely.test', isPrimary: true, removedAt: new Date() },
      { schoolId: lonely, type: 'EMAIL', value: 'head@lonely.test', isPrimary: true },
      { schoolId: lonely, type: 'PHONE', value: '+250788000009', isPrimary: true },
    ] });
    const r2 = (await http().get(`${A}/review`).query({ campId: physicsCamp }).set(bearer(admin)).expect(200)).body;
    expect(r2.schoolsWithoutRecipient).toBe(0);
    expect(r2.schools.find((s: any) => s.schoolId === lonely).recipients).toEqual([{ email: 'head@lonely.test', label: "The school's e-mail" }]);

    // Owner 2026-12-12: every e-mail associated with the school — the head teacher, the contact person and the Olympiad
    // coordinator of its latest registration (never a rejected one), and all its own addresses (primary first), each once.
    const edition = await p().competitionEdition.create({ data: { year: 2092, name: 'Camp Recipients Test 2092', status: 'CLOSED', registrationOpensAt: new Date('2092-01-01'), registrationClosesAt: new Date('2092-02-01') } });
    const reg = (n: number, over: object) => ({
      editionId: edition.id, reference: `ROC92-00000${n}`, sequence: n, schoolKey: `id:${jSchool}:${n}`, schoolId: jSchool, schoolName: 'J School', schoolProvince: 'Kigali',
      schoolDistrict: 'Gasabo', schoolSector: 'Remera', schoolType: 'PUBLIC' as const, contactFirstName: 'Aline', contactLastName: 'Uwase', contactEmail: 'Contact@J.test', contactPhone: '+250788000001',
      contactRole: 'DIRECTOR_OF_STUDIES' as const, headTeacherFirstName: 'Jean', headTeacherLastName: 'Habimana', headTeacherEmail: 'head@j.test', headTeacherPhone: '+250788000002',
      coordinatorFirstName: 'Jean', coordinatorLastName: 'Coordinator', coordinatorEmail: 'ci.coord@test.local', coordinatorPhone: '+250788000003', coordinatorTestDeliveryEmail: 'tests@j.test',
      primaryP5P6: 0, juniorS1S3: 10, seniorS4S5: 5, totalStudents: 15, idempotencyKey: randomUUID(), requestHash: 'x', response: {}, ...over,
    });
    await p().competitionRegistration.create({ data: reg(1, { submittedAt: new Date('2092-01-10'), headTeacherEmail: 'old-head@j.test' }) });
    await p().competitionRegistration.create({ data: reg(2, { submittedAt: new Date('2092-01-20') }) });
    await p().competitionRegistration.create({ data: reg(3, { submittedAt: new Date('2092-01-30'), status: 'REJECTED', headTeacherEmail: 'rejected@j.test' }) });
    const extra = await p().schoolContact.create({ data: { schoolId: lonely, type: 'EMAIL', value: 'office@lonely.test' } });
    const r3 = (await http().get(`${A}/review`).query({ campId: physicsCamp }).set(bearer(admin)).expect(200)).body;
    expect(r3.schools.find((s: any) => s.schoolId === jSchool).recipients).toEqual([
      { email: 'ci.coord@test.local', label: 'Jean Coordinator (Olympiad coordinator)' },
      { email: 'head@j.test', label: 'Jean Habimana (Head teacher)' },
      { email: 'contact@j.test', label: 'Aline Uwase (Contact person)' },
    ]);
    expect(r3.schools.find((s: any) => s.schoolId === lonely).recipients).toEqual([
      { email: 'head@lonely.test', label: "The school's e-mail" }, { email: 'office@lonely.test', label: "The school's e-mail" },
    ]);
    // Put the school back as the later tests expect it.
    await p().competitionRegistration.deleteMany({ where: { editionId: edition.id } });
    await p().competitionEdition.delete({ where: { id: edition.id } });
    await p().schoolContact.update({ where: { id: extra.id }, data: { removedAt: new Date() } });   // contacts are never deleted
  });

  it('publication: in the background; numbers, frozen letters, one e-mail per student, ONE per school and recipient, never twice', async () => {
    const pub = (await http().post(`${A}/publish`).set(bearer(admin)).send({ campId: physicsCamp, schoolRecipients: { [lonely]: ['head@lonely.test', 'Office@Lonely.test', 'not-an-email'] } }).expect(201)).body;
    expect(pub).toMatchObject({ total: 2, processed: 0, finishedAt: null });
    expect((await inv(ctx.ids.studentJunior, physicsCamp)).status).toBe('QUEUED');
    expect((await http().get(`${A}/publications/${pub.id}`).set(bearer(admin)).expect(200)).body).toMatchObject({ total: 2, processed: 0, finished: false });
    expect(await drain()).toBe(2);
    expect((await http().get(`${A}/publications/${pub.id}`).set(bearer(admin)).expect(200)).body).toMatchObject({ total: 2, processed: 2, finished: true, schoolEmails: 3 });
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    expect([j.referenceNumber, s.referenceNumber].sort()).toEqual(['ROF/CAMP/2026/PHYS/0001', 'ROF/CAMP/2026/PHYS/0002']);
    expect(j).toMatchObject({ status: 'PUBLISHED', studentEmail: 'student.j@test.local', publicationId: pub.id });
    expect((j.values as any).letter).toMatchObject({ title: 'Invitation to the Physics December Camp 2026', subject: 'Physics', signatory: { name: 'Obed Nsanzimfura' } });
    // The student's e-mail: their own invitation in the LMS (signed in), not the homepage.
    const [studentMail] = await emails({ invitationId: j.id, kind: 'STUDENT_INVITATION' });
    const d = await p().emailDelivery.findUniqueOrThrow({ where: { id: studentMail.deliveryId } });
    expect(d).toMatchObject({ recipientEmail: 'student.j@test.local', subject: 'Congratulations! You have been selected for the ROF Physics December Camp 2026' });
    expect(d.body).toContain(`/student/camp-confirmation/${j.id}`);
    const note = await p().notification.findFirstOrThrow({ where: { userId: ctx.ids.studentJunior, type: 'camp.invitation.sent' } });
    expect(note.link).toBe(`/student/camp-confirmation/${j.id}`);
    // Schools: one e-mail per school and recipient, listing that school's students only.
    const school = await emails({ publicationId: pub.id, kind: 'SCHOOL_INVITATION' });
    expect(school.map((e) => `${e.schoolId === lonely ? 'lonely' : 'j'} ${e.recipient} ${e.studentCount}`).sort()).toEqual(['j ci.coord@test.local 1', 'lonely head@lonely.test 1', 'lonely office@lonely.test 1']);
    const lonelyMail = await p().emailDelivery.findUniqueOrThrow({ where: { id: school.find((e) => e.schoolId === lonely)!.deliveryId } });
    expect(lonelyMail.body).toContain('Dear Head of No Coordinator School,');
    expect(lonelyMail.body).toContain('/teacher/camp-invitations');
    const jName = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { firstName: true, lastName: true } });
    expect(lonelyMail.body).not.toContain(`${jName.firstName} ${jName.lastName}`);   // the other school's student
    // Running again sends nothing more; publishing again finds nothing.
    expect(await drain()).toBe(0);
    expect(await p().campEmail.count({ where: { publicationId: pub.id } })).toBe(5);
    expect(await code(http().post(`${A}/publish`).set(bearer(admin)).send({ campId: physicsCamp }))).toEqual([409, 'NOTHING_TO_PUBLISH']);
    expect(JSON.stringify(await p().auditLog.findMany({ where: { action: { in: ['CAMP_INVITATION_SENT', 'CAMP_INVITATIONS_PUBLISHED'] } } }))).not.toContain('@test.local');
  });

  it("students: their own invitations only; the answer with the exact time and the parent's contacts, or a reason", async () => {
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const mine = (await http().get(ME).set(bearer(sj)).expect(200)).body;
    expect(mine.map((i: any) => i.id)).toEqual([j.id]);
    expect(mine[0]).toMatchObject({ subject: 'Physics', open: true, answer: null, camp: { name: 'Physics December Camp 2026', arrivalMode: 'EXACT_TIME' } });
    await http().get(`${ME}/${j.id}`).set(bearer(sj)).expect(200);
    expect((await http().get(`${ME}/${j.id}/letter.pdf`).set(bearer(sj)).expect(200)).headers['content-type']).toContain('application/pdf');
    // Another student: a 404, never the invitation.
    for (const path of [`${ME}/${j.id}`, `${ME}/${j.id}/letter.pdf`]) expect((await http().get(path).set(bearer(sj2))).status).toBe(404);
    expect((await http().post(`${ME}/${j.id}/answer`).set(bearer(sj2)).send({ attending: false, declineReason: 'x' })).status).toBe(404);
    // Validation: a reason to decline; the arrival and the parent's contacts to attend.
    expect(await code(http().post(`${ME}/${j.id}/answer`).set(bearer(sj)).send({ attending: false }))).toEqual([400, 'INVALID_RESPONSE']);
    expect(await code(http().post(`${ME}/${j.id}/answer`).set(bearer(sj)).send({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '10:30' }))).toEqual([400, 'INVALID_RESPONSE']);
    const yes = (await http().post(`${ME}/${j.id}/answer`).set(bearer(sj)).send({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '10:30', contactPhone: '+250788000001', ...parent }).expect(201)).body;
    expect(yes.answer).toMatchObject({ response: 'ATTENDING', arrivalDate: '2026-12-20', arrivalTime: '10:30', guardianName: 'Marie' });
    // The paper's camp selection is confirmed; the student gets a confirmation e-mail; the publisher a notice.
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: physicsSubJ } })).status).toBe('CONFIRMED');
    expect(await p().campEmail.count({ where: { invitationId: j.id, kind: 'STUDENT_CONFIRMATION' } })).toBe(1);
    expect(await p().notification.count({ where: { userId: ctx.ids.admin, type: 'camp.invitation.answered' } })).toBe(1);
    expect(JSON.stringify(await p().auditLog.findMany({ where: { action: 'CAMP_INVITATION_ANSWERED' } }))).not.toContain('+250788');
    // Declining (with a reason) puts back what this invitation confirmed.
    const no = (await http().post(`${ME}/${j.id}/answer`).set(bearer(sj)).send({ attending: false, declineReason: 'Family event' }).expect(201)).body;
    expect(no.answer).toMatchObject({ response: 'DECLINED', declineReason: 'Family event', arrivalDate: null });
    expect((await p().submissionCampSelection.findUniqueOrThrow({ where: { submissionId: physicsSubJ } })).status).toBe('SELECTED');
    await http().post(`${ME}/${j.id}/answer`).set(bearer(sj)).send({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '09:00', ...parent }).expect(201);
  });

  it('a camp for every subject with arrival periods: the student chooses one of the periods', async () => {
    await http().post(`${A}/publish`).set(bearer(admin)).send({ campId: mixedCamp }).expect(201);
    await drain();
    const j2 = await inv(ctx.ids.studentJunior2, mixedCamp);
    expect(j2.referenceNumber).toMatch(/^ROF\/CAMP\/2026\/MATH\/000[34]$/);   // one sequence per prefix and year, across camps
    expect(await code(http().post(`${ME}/${j2.id}/answer`).set(bearer(sj2)).send({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '10:00', ...parent }))).toEqual([400, 'INVALID_RESPONSE']);
    expect(await code(http().post(`${ME}/${j2.id}/answer`).set(bearer(sj2)).send({ attending: true, arrivalDate: '2026-12-20', arrivalPeriod: 'Evening', ...parent }))).toEqual([400, 'INVALID_RESPONSE']);
    const ok = (await http().post(`${ME}/${j2.id}/answer`).set(bearer(sj2)).send({ attending: true, arrivalDate: '2026-12-20', arrivalPeriod: 'Morning (8:00–12:00)', ...parent }).expect(201)).body;
    expect(ok.answer).toMatchObject({ response: 'ATTENDING', arrivalPeriod: 'Morning (8:00–12:00)', arrivalTime: null });
    // student.j is in two camps: both are theirs.
    expect((await http().get(ME).set(bearer(sj)).expect(200)).body).toHaveLength(2);
  });

  it("the school's representatives: their school's students, letters and answers only (no family phone numbers); reminders", async () => {
    const view = (await http().get(SCHOOL).set(bearer(teacher)).expect(200)).body;
    expect(view.schools).toEqual([expect.objectContaining({ id: jSchool })]);
    expect(view.invitations.map((i: any) => i.subject).sort()).toEqual(['Mathematics', 'Mathematics', 'Physics']);
    expect(view.invitations.every((i: any) => i.schoolId === jSchool)).toBe(true);
    const physicsJ = view.invitations.find((i: any) => i.subject === 'Physics');
    expect(physicsJ.answer).toMatchObject({ response: 'ATTENDING', arrivalTime: '09:00' });
    expect(JSON.stringify(view)).not.toMatch(/guardianPhone|contactPhone|\+250788/);
    await http().get(`${SCHOOL}/${physicsJ.id}/letter.pdf`).set(bearer(teacher)).expect(200);
    // Another school's invitation: a 404.
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    expect((await http().get(`${SCHOOL}/${s.id}/letter.pdf`).set(bearer(teacher))).status).toBe(404);
    // Students and staff are refused on the school routes.
    expect((await http().get(SCHOOL).set(bearer(sj))).status).toBe(403);
    expect((await http().get(SCHOOL).set(bearer(admin))).status).toBe(403);
    // Reminders: only the students who have not answered (student.j has not answered the camp for every subject yet).
    expect((await http().post(`${SCHOOL}/remind`).set(bearer(teacher)).send({ campId: mixedCamp }).expect(201)).body).toEqual({ reminded: 1, skipped: 0 });
    expect((await http().post(`${SCHOOL}/remind`).set(bearer(teacher)).send({ campId: mixedCamp }).expect(201)).body).toEqual({ reminded: 0, skipped: 1 });
    expect(await p().campEmail.count({ where: { kind: 'STUDENT_REMINDER', invitation: { studentId: ctx.ids.studentJunior } } })).toBe(1);
  });

  it('the dashboard: totals, per camp, per subject, schools with students awaiting; list filters', async () => {
    const d = (await http().get(`${A}/dashboard`).set(bearer(admin)).expect(200)).body;
    expect(d.totals).toMatchObject({ selected: 4, published: 4, assigned: 0, queued: 0, confirmed: 2, declined: 0, awaiting: 2 });
    expect(d.totals.emails.pending + d.totals.emails.sent + d.totals.emails.failed).toBe(4);
    expect(d.byCamp.map((c: any) => [c.campName, c.selected, c.confirmed]).sort()).toEqual([['Olympiad December Camp 2026', 2, 1], ['Physics December Camp 2026', 2, 1]]);
    expect(d.bySubject.map((s: any) => [s.subject, s.selected]).sort()).toEqual([['Mathematics', 2], ['Physics', 2]]);
    expect(d.schoolsAwaiting).toHaveLength(2);
    expect(d.schoolsAwaiting).toEqual(expect.arrayContaining([expect.objectContaining({ schoolId: lonely, schoolName: 'No Coordinator School', awaiting: 1 })]));
    const one = (await http().get(`${A}/dashboard`).query({ campId: physicsCamp }).set(bearer(admin)).expect(200)).body;
    expect(one.totals).toMatchObject({ selected: 2, confirmed: 1, awaiting: 1 });
    const list = (await http().get(`${A}/invitations`).query({ campId: physicsCamp, response: 'PENDING' }).set(bearer(admin)).expect(200)).body;
    expect(list.invitations.map((i: any) => i.schoolName)).toEqual(['No Coordinator School']);
    expect((await http().get(`${A}/invitations`).query({ schoolId: jSchool }).set(bearer(admin)).expect(200)).body.total).toBe(3);
    expect((await http().get(`${A}/invitations`).query({ delivery: 'PENDING' }).set(bearer(admin)).expect(200)).body.total).toBe(4);
  });

  it('history, retry of failed e-mails, resend, reminders to students and schools (never twice in 20 hours)', async () => {
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    const history = (await http().get(`${A}/emails`).query({ invitationId: s.id }).set(bearer(admin)).expect(200)).body;
    expect(history.map((e: any) => e.kind)).toEqual(['STUDENT_INVITATION']);
    expect(await code(http().post(`${A}/retry`).set(bearer(admin)).send({ invitationId: s.id }))).toEqual([409, 'NOTHING_TO_RETRY']);
    await p().emailDelivery.update({ where: { id: (await emails({ invitationId: s.id }))[0].deliveryId }, data: { status: 'FAILED', errorMessage: 'bounced' } });
    expect((await http().get(`${A}/invitations`).query({ delivery: 'FAILED' }).set(bearer(admin)).expect(200)).body.invitations.map((i: any) => i.id)).toEqual([s.id]);
    expect((await http().post(`${A}/retry`).set(bearer(admin)).send({ campId: physicsCamp, schoolId: lonely }).expect(201)).body).toEqual({ retried: 1 });
    expect(await code(http().post(`${A}/invitations/${s.id}/resend`).set(bearer(admin)).send({}))).toEqual([400, 'VALIDATION_FAILED']);
    await http().post(`${A}/invitations/${s.id}/resend`).set(bearer(admin)).send({ reason: 'The student did not find the e-mail' }).expect(201);
    expect((await inv(ctx.ids.studentSenior, physicsCamp)).resendCount).toBe(1);
    expect(await p().campEmail.count({ where: { invitationId: s.id, kind: 'STUDENT_RESEND' } })).toBe(1);
    // Reminders: the pending students of the camp, then not again.
    expect((await http().post(`${A}/reminders/students`).set(bearer(admin)).send({ campId: physicsCamp }).expect(201)).body).toEqual({ reminded: 1, skipped: 0 });
    expect((await http().post(`${A}/reminders/students`).set(bearer(admin)).send({ campId: physicsCamp }).expect(201)).body).toEqual({ reminded: 0, skipped: 1 });
    // Schools: one consolidated reminder per school with pending students, to the recipients used before.
    expect((await http().post(`${A}/reminders/schools`).set(bearer(admin)).send({ campId: physicsCamp }).expect(201)).body).toEqual({ schools: 1, skipped: [] });
    expect((await emails({ campId: physicsCamp, kind: 'SCHOOL_REMINDER' })).map((e) => e.recipient).sort()).toEqual(['head@lonely.test', 'office@lonely.test']);
    expect((await http().post(`${A}/reminders/schools`).set(bearer(admin)).send({ campId: physicsCamp }).expect(201)).body).toEqual({ schools: 0, skipped: [{ schoolId: lonely, reason: 'RECENTLY_REMINDED' }] });
  });

  it("corrections by a manager: audited with the original and new values (phone numbers masked); the camper's stream", async () => {
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    expect(await code(http().patch(`${A}/invitations/${s.id}/response`).set(bearer(admin)).send({ attending: true, arrivalDate: '2026-12-21', arrivalTime: '08:00', ...parent }))).toEqual([400, 'VALIDATION_FAILED']);
    const c = (await http().patch(`${A}/invitations/${s.id}/response`).set(bearer(admin)).send({ attending: true, arrivalDate: '2026-12-21', arrivalTime: '08:00', ...parent, reason: 'Phoned the school' }).expect(200)).body;
    expect(c.changed).toEqual(expect.arrayContaining(['response', 'arrivalDate', 'arrivalTime', 'guardianName', 'guardianPhone']));
    const log = (await http().get(`${A}/invitations/${s.id}/corrections`).set(bearer(admin)).expect(200)).body;
    expect(log[0]).toMatchObject({ by: expect.any(String), reason: 'Phoned the school', changes: { response: { from: 'PENDING', to: 'ATTENDING' }, guardianPhone: { from: null, to: '(set)' } } });
    expect(JSON.stringify(log)).not.toContain('+250788');
    expect((await http().patch(`${A}/invitations/${s.id}/response`).set(bearer(coach)).send({ attending: false, declineReason: 'x', reason: 'abc' })).status).toBe(403);
    // Stream: set, trimmed, audited; the subject of a published invitation never changes.
    expect((await http().patch(`${A}/invitations/${s.id}`).set(bearer(admin)).send({ stream: '  Stream A ' }).expect(200)).body).toMatchObject({ stream: 'Stream A' });
    expect(await code(http().patch(`${A}/invitations/${s.id}`).set(bearer(admin)).send({ disciplineId: maths }))).toEqual([409, 'ALREADY_PUBLISHED']);
  });

  it("the Parental Release Form (owner 2026-12-12): printed for the student, uploaded later, opened by the student's school and staff only", async () => {
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    expect((await http().get(`${ME}/${j.id}`).set(bearer(sj)).expect(200)).body.parentalForm).toEqual({ uploaded: false, uploadedAt: null, fileName: null });
    // The blank form, with the student's name and the camp: only for the student's own invitation.
    const blank = await http().get(`${ME}/${j.id}/parental-form-blank.pdf`).set(bearer(sj)).expect(200);
    expect(blank.headers['content-type']).toContain('application/pdf');
    expect(blank.headers['content-disposition']).toMatch(/Parental_Release_Form_/);
    expect((await http().get(`${ME}/${j.id}/parental-form-blank.pdf`).set(bearer(sj2))).status).toBe(404);
    // Nothing uploaded yet: listed as missing; a reminder to the students who will attend without a form.
    const missing = (await http().get(`${A}/invitations`).query({ campId: physicsCamp, parentalForm: 'MISSING' }).set(bearer(admin)).expect(200)).body;
    expect(missing.invitations.map((i: any) => i.id)).toContain(j.id);
    expect(missing.invitations.every((i: any) => i.parentalForm.uploaded === false)).toBe(true);
    expect(await code(http().get(`${ME}/${j.id}/parental-form`).set(bearer(sj)))).toEqual([404, 'NO_PARENTAL_FORM']);
    await p().campInvitation.update({ where: { id: j.id }, data: { lastReminderAt: null } });
    const reminded = (await http().post(`${A}/reminders/students`).set(bearer(admin)).send({ campId: physicsCamp, missingForm: true }).expect(201)).body;
    expect(reminded.reminded).toBeGreaterThanOrEqual(1);
    const [formReminder] = await p().campEmail.findMany({ where: { invitationId: j.id, kind: 'STUDENT_REMINDER' }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect((await p().emailDelivery.findUniqueOrThrow({ where: { id: formReminder.deliveryId } })).subject).toBe('Reminder: please upload your signed Parental Release Form for the Physics December Camp 2026');
    // Uploading: a file is needed, of an allowed type, on the student's own invitation only.
    expect(await code(http().post(`${ME}/${j.id}/parental-form`).set(bearer(sj)))).toEqual([400, 'FILE_REQUIRED']);
    expect(await code(http().post(`${ME}/${j.id}/parental-form`).set(bearer(sj)).attach('file', Buffer.from('just text'), 'form.txt'))).toEqual([415, 'FILE_TYPE_NOT_ALLOWED']);
    expect((await http().post(`${ME}/${j.id}/parental-form`).set(bearer(sj2)).attach('file', PDF, 'form.pdf')).status).toBe(404);
    const up = (await http().post(`${ME}/${j.id}/parental-form`).set(bearer(sj)).attach('file', PDF, 'signed form.pdf').expect(201)).body;
    expect(up.parentalForm).toMatchObject({ uploaded: true, uploadedAt: expect.any(String) });
    const first = (await inv(ctx.ids.studentJunior, physicsCamp)).consentFileId;
    expect((await p().fileObject.findUniqueOrThrow({ where: { id: first! } })).purpose).toBe('CAMP_CONSENT_FORM');
    // The student, their school and staff open it; another school, another student and a Coach never.
    expect(Buffer.compare((await http().get(`${ME}/${j.id}/parental-form`).set(bearer(sj)).buffer(true).expect(200)).body, PDF)).toBe(0);
    expect((await http().get(`${SCHOOL}/${j.id}/parental-form`).set(bearer(teacher)).expect(200)).headers['content-disposition']).toMatch(/Parental_Release_Form_.+_signed\.pdf/);
    expect((await http().get(`${SCHOOL}/${s.id}/parental-form`).set(bearer(teacher))).status).toBe(404);
    await http().get(`${A}/invitations/${j.id}/parental-form`).set(bearer(admin)).expect(200);
    expect((await http().get(`${A}/invitations/${j.id}/parental-form`).set(bearer(coach))).status).toBe(403);
    expect((await http().get(`${ME}/${j.id}/parental-form`).set(bearer(sj2))).status).toBe(404);
    expect((await http().get(`${A}/invitations/${s.id}/parental-form`).set(bearer(admin))).status).toBe(404);
    // The school sees that it is uploaded; staff see it in the list (filter) and every opening is audited.
    expect((await http().get(SCHOOL).set(bearer(teacher)).expect(200)).body.invitations.find((i: any) => i.id === j.id).parentalForm.uploaded).toBe(true);
    const uploaded = (await http().get(`${A}/invitations`).query({ campId: physicsCamp, parentalForm: 'UPLOADED' }).set(bearer(admin)).expect(200)).body;
    expect(uploaded.invitations.map((i: any) => i.id)).toEqual([j.id]);
    expect(await p().auditLog.count({ where: { action: 'CAMP_CONSENT_FORM_VIEWED', entityId: j.id } })).toBe(2);
    // A new upload replaces the earlier one (the earlier file is left for the nightly clean-up).
    await http().post(`${ME}/${j.id}/parental-form`).set(bearer(sj)).attach('file', PDF, 'again.pdf').expect(201);
    const second = (await inv(ctx.ids.studentJunior, physicsCamp)).consentFileId;
    expect(second).not.toBe(first);
    expect(await p().auditLog.count({ where: { action: { in: ['CAMP_CONSENT_FORM_UPLOADED', 'CAMP_CONSENT_FORM_REPLACED'] }, entityId: j.id } })).toBe(2);
  });

  it('the CSV (no spreadsheet formula); the deadline closes answers, publication and reminders', async () => {
    await p().campInvitation.updateMany({ where: { studentId: ctx.ids.studentSenior }, data: { notes: '=HYPERLINK("x")' } });
    const csv = (await http().get(`${A}/invitations.csv`).query({ campId: physicsCamp }).set(bearer(admin)).expect(200)).text;
    expect(csv.split('\r\n')[0]).toContain('Subject,Stream,Status');
    expect(csv.split('\r\n')[0]).toMatch(/,Parental form$/);
    expect(csv).toMatch(/,Uploaded \d{4}-\d{2}-\d{2}\r\n/);
    expect(csv).toContain('Stream A');
    expect(csv).toContain(`'=HYPERLINK`);
    await p().camp.update({ where: { id: physicsCamp }, data: { confirmationDeadline: new Date(Date.now() - 60_000) } });
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    expect((await http().get(`${ME}/${j.id}`).set(bearer(sj)).expect(200)).body.open).toBe(false);
    expect(await code(http().post(`${ME}/${j.id}/answer`).set(bearer(sj)).send({ attending: false, declineReason: 'x' }))).toEqual([409, 'RESPONSES_CLOSED']);
    expect(await code(http().post(`${ME}/${j.id}/parental-form`).set(bearer(sj)).attach('file', PDF, 'late.pdf'))).toEqual([409, 'RESPONSES_CLOSED']);
    await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: physicsCamp, studentIds: [ctx.ids.studentJunior2] }).expect(201);
    expect(await code(http().post(`${A}/publish`).set(bearer(admin)).send({ campId: physicsCamp }))).toEqual([409, 'CAMP_NOT_READY']);
    expect(await code(http().post(`${A}/reminders/students`).set(bearer(admin)).send({ campId: physicsCamp }))).toEqual([409, 'RESPONSES_CLOSED']);
  });

  it('sending access by grant: a Coach never', async () => {
    const coachId = (await p().user.findUniqueOrThrow({ where: { username: 'mentor.j' } })).id;
    expect(await code(http().post(`${A}/senders`).set(bearer(sa)).send({ userId: coachId, reason: 'try' }))).toEqual([400, 'OVERRIDE_NOT_ALLOWED']);
    expect((await http().get(`${A}/senders`).set(bearer(sa)).expect(200)).body).toEqual([]);
  });

  it('selecting students only, by grant (owner 2026-12-27): a Coach selects and removes drafts, never publishes or sees answers', async () => {
    const coachId = (await p().user.findUniqueOrThrow({ where: { username: 'mentor.j' } })).id;
    const granted = (await http().post(`${A}/senders`).set(bearer(sa)).send({ userId: coachId, reason: 'Selects the Physics campers', access: 'SELECT' }).expect(201)).body;
    expect(granted).toEqual([expect.objectContaining({ access: 'SELECT', user: expect.objectContaining({ id: coachId }) })]);
    const c = await login(ctx, 'mentor.j');
    expect((await http().get('/api/v1/me/permissions').set(bearer(c)).expect(200)).body.permissions).toEqual(expect.arrayContaining(['campInvitations.select']));
    await http().get(`${A}/options`).set(bearer(c)).expect(200);
    await http().get(`${A}/schools`).query({ search: 'No Coord' }).set(bearer(c)).expect(200);
    const list = (await http().get(`${A}/candidates`).query({ campId: physicsCamp, assigned: 'yes' }).set(bearer(c)).expect(200)).body;
    const j2 = list.students.find((s: { studentId: string }) => s.studentId === ctx.ids.studentJunior2);
    expect(j2.thisCamp).toMatchObject({ id: expect.any(String), status: 'ASSIGNED' });
    await http().get(`${A}/candidates/ids`).query({ campId: physicsCamp }).set(bearer(c)).expect(200);
    await http().delete(`${A}/assignments/${j2.thisCamp.id}`).set(bearer(c)).expect(200);
    expect((await http().post(`${A}/assignments`).set(bearer(c)).send({ campId: physicsCamp, studentIds: [ctx.ids.studentJunior2] }).expect(201)).body.assigned).toBe(1);
    // A published invitation is never removed; nothing beyond selecting.
    const published = await inv(ctx.ids.studentJunior, physicsCamp);
    expect(await code(http().delete(`${A}/assignments/${published.id}`).set(bearer(c)))).toEqual([409, 'ALREADY_PUBLISHED']);
    // Each request is made only when it is awaited (a supertest request starts at once).
    const refused = [
      () => http().get(`${A}/review`).query({ campId: physicsCamp }).set(bearer(c)),
      () => http().post(`${A}/publish`).set(bearer(c)).send({ campId: physicsCamp }),
      () => http().get(`${A}/invitations`).query({ campId: physicsCamp }).set(bearer(c)),
      () => http().get(`${A}/dashboard`).set(bearer(c)),
      () => http().get(`${A}/senders`).set(bearer(c)),
      () => http().get(`${A}/template`).set(bearer(c)),
    ];
    for (const req of refused) expect((await req()).status).toBe(403);
    // Revoking ends it.
    await http().delete(`${A}/senders/${granted[0].overrideId}`).set(bearer(sa)).expect(200);
    expect((await http().get(`${A}/options`).set(bearer(await login(ctx, 'mentor.j')))).status).toBe(403);
    expect((await http().get(`${A}/senders`).set(bearer(admin)).expect(200)).body).toEqual([]);
  });

  it('inviting the students of a saved report (owner 2027-01-01): counted, added as drafts once, students only; a report of other people refused', async () => {
    const j2 = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior2 } })).username;
    const lvl = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior2 }, select: { gradeLevel: true, divisionId: true } });
    const fresh = await p().user.create({ data: { username: 'camp.report.new', firstName: 'Report', lastName: 'Camper', email: 'camp.report.new@test.local', role: 'STUDENT', activatedAt: new Date(), gradeLevel: lvl.gradeLevel, divisionId: lvl.divisionId } });
    const R = '/api/v1/reports';
    const report = (await http().post(R).set(bearer(sa)).send({ name: 'Campers list', source: 'STUDENTS', columns: ['fullName'], filters: [{ field: 'username', op: 'eq', value: `${j2}, camp.report.new` }] }).expect(201)).body;
    expect((await http().get(`${R}/${report.id}/students`).set(bearer(admin)).expect(200)).body).toMatchObject({ report: { name: 'Campers list' }, students: 2 });
    const added = (await http().post(`${R}/${report.id}/camp-assignments`).set(bearer(admin)).send({ campId: physicsCamp }).expect(201)).body;
    expect(added).toMatchObject({ listed: 2, assigned: 1, alreadyInCamp: 1 });
    expect((await inv(fresh.id, physicsCamp)).status).toBe('ASSIGNED');
    // Again: nothing new.
    expect((await http().post(`${R}/${report.id}/camp-assignments`).set(bearer(admin)).send({ campId: physicsCamp }).expect(201)).body).toMatchObject({ assigned: 0, alreadyInCamp: 2 });
    const teachers = (await http().post(R).set(bearer(sa)).send({ name: 'Teachers', source: 'TEACHERS', columns: ['fullName'] }).expect(201)).body;
    expect(await code(http().post(`${R}/${teachers.id}/camp-assignments`).set(bearer(admin)).send({ campId: physicsCamp }))).toEqual([400, 'REPORT_NOT_STUDENTS']);
    // Without camp selection access: refused.
    expect((await http().post(`${R}/${report.id}/camp-assignments`).set(bearer(teacher)).send({ campId: physicsCamp })).status).toBe(403);
    const draft = await inv(fresh.id, physicsCamp);
    await http().delete(`${A}/assignments/${draft.id}`).set(bearer(admin)).expect(200);
  });

  it('letters attached when sent: the student their own letter, a school its school letter (its own students only)', async () => {
    const letters = ctx.app.get(CampLettersService);
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const [studentMail] = await emails({ invitationId: j.id, kind: 'STUDENT_INVITATION' });
    expect((await p().emailDelivery.findUniqueOrThrow({ where: { id: studentMail.deliveryId } })).attachmentSource).toBe('camp');
    const mine = (await letters.attachments([studentMail.deliveryId])).get(studentMail.deliveryId)!;
    // The student's letter, then the Parental Release Form to sign (owner 2026-12-12).
    expect(mine.map((a) => a.filename)).toEqual([expect.stringMatching(/_Physics_December_Camp_2026\.pdf$/), expect.stringMatching(/^Parental_Release_Form_.+\.pdf$/)]);
    expect(mine.map((a) => a.content.subarray(0, 5).toString())).toEqual(['%PDF-', '%PDF-']);
    expect((await p().emailDelivery.findUniqueOrThrow({ where: { id: studentMail.deliveryId } })).body).toContain('Parental Release Form is also attached');
    const schoolMail = (await emails({ kind: 'SCHOOL_INVITATION', schoolId: lonely }))[0];
    const attach = schoolMail.attach as any;
    expect(attach.schoolLetter).toMatchObject({ school: { name: 'No Coordinator School' }, students: [{ olympiad: 'Physics', camp: 'Physics December Camp 2026' }] });
    const files = (await letters.attachments([schoolMail.deliveryId])).get(schoolMail.deliveryId)!;
    // The school letter and the school's students' letters (here, one).
    expect(files.map((a) => a.filename)).toEqual(['No_Coordinator_School_December_Camp_students.pdf', expect.stringMatching(/_Physics_December_Camp_2026\.pdf$/)]);
    expect(attach.invitationIds).toEqual([(await inv(ctx.ids.studentSenior, physicsCamp)).id]);
  });

  it('notices: chosen schools (own students, school letter), LMS users and typed addresses; shared page; withdrawal', async () => {
    const coachId = (await p().user.findUniqueOrThrow({ where: { username: 'mentor.j' } })).id;
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    const j2 = await inv(ctx.ids.studentJunior2, mixedCamp);
    // Who can be chosen: staff and teachers, never students.
    expect((await http().get(`${A}/recipient-users`).query({ search: 'Jean Coordinator' }).set(bearer(admin)).expect(200)).body).toEqual([expect.objectContaining({ email: 'ci.coord@test.local', role: 'TEACHER' })]);
    expect((await http().get(`${A}/recipient-users`).query({ search: 'student' }).set(bearer(admin)).expect(200)).body).toEqual([]);
    expect((await http().get(`${A}/recipient-users`).set(bearer(coach))).status).toBe(403);
    // Validation.
    const body = { invitationIds: [j.id, s.id] };
    expect(await code(http().post(`${A}/notify`).set(bearer(admin)).send(body))).toEqual([400, 'NO_RECIPIENT']);
    expect(await code(http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, emails: ['partner@example.org', 'nope'] }))).toEqual([400, 'INVALID_EMAIL']);
    expect(await code(http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, userIds: [ctx.ids.studentJunior] }))).toEqual([400, 'INVALID_RECIPIENT']);
    expect(await code(http().post(`${A}/notify`).set(bearer(admin)).send({ invitationIds: [randomUUID()], emails: ['partner@example.org'] }))).toEqual([409, 'NOTHING_SENT']);
    expect((await http().post(`${A}/notify`).set(bearer(coach)).send({ ...body, emails: ['partner@example.org'] })).status).toBe(403);
    // The notice: the two schools (each its own student), the Coach, a partner's address.
    const res = (await http().post(`${A}/notify`).set(bearer(admin)).send({
      ...body, schools: true, userIds: [coachId], emails: ['Partner@Example.org'], message: 'For the camp team.',
    }).expect(201)).body;
    expect(res).toMatchObject({ students: 2, schools: 2, schoolsWithoutAddress: [], users: 1, emails: 1, lettersAttached: true });
    const mails = await emails({ noticeId: res.noticeId });
    // The school's addresses: its coordinator and e-mail, and those chosen for it at publication (office@lonely.test).
    expect(mails.map((m) => m.recipient).sort()).toEqual(['ci.coord@test.local', 'head@lonely.test', 'mentor.j@test.local', 'office@lonely.test', 'partner@example.org']);
    const lonelyMail = mails.find((m) => m.schoolId === lonely)!;
    expect((lonelyMail.attach as any).schoolLetter.students).toHaveLength(1);
    expect((lonelyMail.attach as any).invitationIds).toEqual([s.id]);   // its own student's letter only
    const lonelyBody = (await p().emailDelivery.findUniqueOrThrow({ where: { id: lonelyMail.deliveryId } })).body!;
    const jName = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { firstName: true, lastName: true } });
    expect(lonelyBody).toContain('For the camp team.');
    expect(lonelyBody).not.toContain(`${jName.firstName} ${jName.lastName}`);   // the other school's student
    const partner = mails.find((m) => m.recipient === 'partner@example.org')!;
    expect((partner.attach as any).invitationIds.sort()).toEqual([j.id, s.id].sort());
    const partnerBody = (await p().emailDelivery.findUniqueOrThrow({ where: { id: partner.deliveryId } })).body!;
    expect(partnerBody).toContain(`${jName.firstName} ${jName.lastName}`);
    expect(partnerBody).not.toContain('/mentor/camp-shared');   // no LMS access for an address
    const files = (await ctx.app.get(CampLettersService).attachments([partner.deliveryId])).get(partner.deliveryId)!;
    expect(files).toHaveLength(2);
    expect((await p().notification.findFirstOrThrow({ where: { userId: coachId, type: 'camp.notice.shared' } })).link).toBe('/mentor/camp-shared');
    expect(JSON.stringify(await p().auditLog.findMany({ where: { action: 'CAMP_NOTICE_SENT' } }))).not.toContain('partner@example.org');
    // The Coach sees the two students (no family phone numbers) and their letters, nothing else.
    const SHARED = '/api/v1/me/shared-camp-invitations';
    const shared = (await http().get(SHARED).set(bearer(coach)).expect(200)).body;
    expect(shared.invitations.map((i: any) => i.id).sort()).toEqual([j.id, s.id].sort());
    expect(JSON.stringify(shared)).not.toMatch(/guardianPhone|contactPhone|\+250788/);
    await http().get(`${SHARED}/${j.id}/letter.pdf`).set(bearer(coach)).expect(200);
    expect((await http().get(`${SHARED}/${j2.id}/letter.pdf`).set(bearer(coach))).status).toBe(404);
    expect((await http().get(SHARED).set(bearer(teacher)).expect(200)).body.invitations).toEqual([]);   // not a recipient
    expect((await http().get(SHARED).set(bearer(sj))).status).toBe(403);
    // The history; the dashboard; withdrawal ends the Coach's access (e-mails already sent stay sent).
    const list = (await http().get(`${A}/notices`).set(bearer(admin)).expect(200)).body;
    const n = list.find((x: any) => x.id === res.noticeId);
    expect(n.recipients.map((r: any) => r.kind).sort()).toEqual(['EMAIL', 'SCHOOL', 'SCHOOL', 'USER']);
    expect((await http().get(`${A}/dashboard`).set(bearer(admin)).expect(200)).body.shared).toEqual({ schools: 2, users: 1, emails: 1 });
    const coachRecipient = n.recipients.find((r: any) => r.kind === 'USER');
    await http().post(`${A}/notices/recipients/${coachRecipient.id}/withdraw`).set(bearer(admin)).expect(201);
    expect((await http().get(SHARED).set(bearer(coach)).expect(200)).body.invitations).toEqual([]);
    expect((await http().get(`${SHARED}/${j.id}/letter.pdf`).set(bearer(coach))).status).toBe(404);
    expect((await http().get(`${A}/dashboard`).set(bearer(admin)).expect(200)).body.shared).toEqual({ schools: 2, users: 0, emails: 1 });
  });

  it("letters as one ZIP; a school's letter; publishing without notifying the schools", async () => {
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const s = await inv(ctx.ids.studentSenior, physicsCamp);
    const zipRes = await http().post(`${A}/letters.zip`).set(bearer(admin)).send({ invitationIds: [j.id, s.id] }).buffer(true)
      .parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); }).expect(200);
    expect(zipRes.headers['content-type']).toContain('application/zip');
    expect((zipRes.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((zipRes.body as Buffer).readUInt16LE((zipRes.body as Buffer).length - 22 + 10)).toBe(2);
    expect((await http().post(`${A}/letters.zip`).set(bearer(teacher)).send({ invitationIds: [j.id] })).status).toBe(403);
    expect((await http().get(`${A}/school-letter.pdf`).query({ schoolId: jSchool }).set(bearer(admin)).expect(200)).headers['content-type']).toContain('application/pdf');
    const empty = (await p().school.create({ data: { name: 'Empty School', location: 'Musanze', district: 'Musanze' } })).id;
    expect((await http().get(`${A}/school-letter.pdf`).query({ schoolId: empty }).set(bearer(admin))).status).toBe(404);
    // A new camp published without the school e-mails: the students are e-mailed, the schools wait for a notice.
    const later = (await http().post(`${A}/camps`).set(bearer(sa)).send(details({ campName: 'Maths Camp Later', disciplineId: maths, confirmationDeadline: minutes(60 * 24) })).expect(201)).body.id;
    await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: later, studentIds: [ctx.ids.studentJunior2] }).expect(201);
    const pub = (await http().post(`${A}/publish`).set(bearer(admin)).send({ campId: later, notifySchools: false }).expect(201)).body;
    expect(await drain()).toBe(1);
    expect((await http().get(`${A}/publications/${pub.id}`).set(bearer(admin)).expect(200)).body).toMatchObject({ finished: true, schoolEmails: 0, notifySchools: false });
    expect(await p().campEmail.count({ where: { publicationId: pub.id, kind: 'STUDENT_INVITATION' } })).toBe(1);
  });

  it('a school with more than 30 students: the school letter and every letter, over numbered e-mails; never queued twice; only its own students', async () => {
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const big = (await p().school.create({ data: { name: 'Big Camp School', location: 'Rubavu', district: 'Rubavu' } })).id;
    const { divisionId, gradeLevel } = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { divisionId: true, gradeLevel: true } });
    const ids: string[] = [];
    for (let i = 1; i <= 31; i++) {
      const u = await p().user.create({ data: { username: `ci.big${i}`, firstName: `Big${i}`, lastName: 'Camper', email: `ci.big${i}@test.local`, role: 'STUDENT', passwordHash: hash, activatedAt: new Date(), schoolId: big, divisionId, gradeLevel } });
      ids.push(u.id);
    }
    const bigCamp = (await http().post(`${A}/camps`).set(bearer(sa)).send(details({ campName: 'Physics Camp Big School', confirmationDeadline: minutes(60 * 24) })).expect(201)).body.id;
    await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: bigCamp, studentIds: ids }).expect(201);
    const pub = (await http().post(`${A}/publish`).set(bearer(admin)).send({ campId: bigCamp, schoolRecipients: { [big]: ['head@big.test'] } }).expect(201)).body;
    expect(await drain()).toBe(31);
    const mails = await p().campEmail.findMany({ where: { publicationId: pub.id, kind: 'SCHOOL_INVITATION' }, orderBy: { part: 'asc' } });
    expect(mails.map((m) => [m.recipient, m.part, m.schoolId === big])).toEqual([['head@big.test', 1, true], ['head@big.test', 2, true]]);
    const [one, two] = mails.map((m) => m.attach as any);
    expect(one.schoolLetter.students).toHaveLength(31);
    expect(one.invitationIds).toHaveLength(30);
    expect(two.schoolLetter).toBeUndefined();
    expect(two.invitationIds).toHaveLength(1);
    // Every letter of the school exactly once, and only this school's students.
    const all = [...one.invitationIds, ...two.invitationIds];
    expect(new Set(all).size).toBe(31);
    expect(await p().campInvitation.count({ where: { id: { in: all }, schoolId: big } })).toBe(31);
    const d1 = await p().emailDelivery.findUniqueOrThrow({ where: { id: mails[0].deliveryId } });
    expect(d1.subject).toContain('(e-mail 1 of 2)');
    expect(d1.body).toContain('The other students\' letters follow in 1 more e-mail');
    const files = await ctx.app.get(CampLettersService).attachments(mails.map((m) => m.deliveryId));
    expect(files.get(mails[0].deliveryId)!.map((f) => f.filename)).toEqual(['Big_Camp_School_December_Camp_students.pdf', ...Array.from({ length: 30 }, () => expect.stringMatching(/^Big\d+_Camper_Physics_Camp_Big_School\.pdf$/))]);
    expect(files.get(mails[1].deliveryId)).toHaveLength(1);
    // A second run (a retry) queues nothing more.
    await p().campPublication.update({ where: { id: pub.id }, data: { finishedAt: null } });
    await drain();
    expect(await p().campEmail.count({ where: { publicationId: pub.id, kind: 'SCHOOL_INVITATION' } })).toBe(2);
    // A notice to the school: the same letters over two e-mails, to its addresses only.
    const res = (await http().post(`${A}/notify`).set(bearer(admin)).send({ campId: bigCamp, schools: true, requestKey: randomUUID() }).expect(201)).body;
    expect(res).toMatchObject({ students: 31, schools: 1, lettersAttached: true });
    const notice = await emails({ noticeId: res.noticeId });
    expect(notice.map((m) => [m.recipient, m.part])).toEqual([['head@big.test', 1], ['head@big.test', 2]]);
    expect((notice[0].attach as any).schoolLetter.school.name).toBe('Big Camp School');
  }, 90_000);   // 31 students' PDF letters are drawn

  it('accidental repeats are never sent twice; a deliberate repeat and any different notice go out', async () => {
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const body = { invitationIds: [j.id], emails: ['repeat@example.org'], message: 'First message.' };
    const key = randomUUID();
    const first = (await http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, requestKey: key }).expect(201)).body;
    const count = () => p().campEmail.count({ where: { recipient: 'repeat@example.org' } });
    expect(await count()).toBe(1);
    // The same submission again (double-click, retried request): the first answer, nothing sent again.
    const again = (await http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, requestKey: key }).expect(201)).body;
    expect(again).toMatchObject({ noticeId: first.noticeId, repeated: true });
    const both = await Promise.all([1, 2].map(() => http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, requestKey: key })));
    expect(both.map((r) => r.body.noticeId)).toEqual([first.noticeId, first.noticeId]);
    expect(await count()).toBe(1);
    // Someone else cannot reuse the key.
    expect(await code(http().post(`${A}/notify`).set(bearer(sa)).send({ ...body, requestKey: key }))).toEqual([409, 'REQUEST_KEY_USED']);
    // The identical notice again (a new page, a new key) within minutes: refused until confirmed.
    expect(await code(http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, requestKey: randomUUID() }))).toEqual([409, 'DUPLICATE_NOTICE']);
    expect(await count()).toBe(1);
    const confirmed = (await http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, requestKey: randomUUID(), confirmRepeat: true }).expect(201)).body;
    expect(confirmed.noticeId).not.toBe(first.noticeId);
    expect(await count()).toBe(2);
    // A follow-up with something different goes out at once.
    await http().post(`${A}/notify`).set(bearer(admin)).send({ ...body, message: 'Updated arrival time.', requestKey: randomUUID() }).expect(201);
    expect(await count()).toBe(3);
    // Another administrator sending the same notice is not blocked by the first one's.
    await http().post(`${A}/notify`).set(bearer(sa)).send({ ...body, requestKey: randomUUID() }).expect(201);
    expect(await count()).toBe(4);
    expect(await p().auditLog.count({ where: { action: 'CAMP_NOTICE_SENT', metadata: { path: ['repeatConfirmed'], equals: true } } })).toBe(1);
  });

  // ── Review fixes (2026-12-11) ─────────────────────────────────────────────────────────────────────────────────────

  it('school reminders: simultaneous requests (any administrator, any instance) queue ONE reminder per school, to all its addresses', async () => {
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const { divisionId, gradeLevel } = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { divisionId: true, gradeLevel: true } });
    const school = (await p().school.create({ data: { name: 'Reminder School', location: 'Nyagatare', district: 'Nyagatare' } })).id;
    const ids: string[] = [];
    for (let i = 1; i <= 2; i++) {
      ids.push((await p().user.create({ data: { username: `ci.rem${i}`, firstName: `Rem${i}`, lastName: 'Student', email: `ci.rem${i}@test.local`, role: 'STUDENT', passwordHash: hash, activatedAt: new Date(), schoolId: school, divisionId, gradeLevel } })).id);
    }
    const camp = (await http().post(`${A}/camps`).set(bearer(sa)).send(details({ campName: 'Reminder Camp', confirmationDeadline: minutes(60 * 24) })).expect(201)).body.id;
    await http().post(`${A}/assignments`).set(bearer(admin)).send({ campId: camp, studentIds: ids }).expect(201);
    await http().post(`${A}/publish`).set(bearer(admin)).send({ campId: camp, schoolRecipients: { [school]: ['head@rem.test', 'office@rem.test'] } }).expect(201);
    await drain();
    // Eight requests at once, from two administrators: one reminder event, one e-mail per address.
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => http().post(`${A}/reminders/schools`).set(bearer(i % 2 ? sa : admin)).send({ campId: camp })));
    expect(res.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(res.reduce((n, r) => n + r.body.schools, 0)).toBe(1);
    expect(res.flatMap((r) => r.body.skipped).filter((s: any) => s.reason === 'RECENTLY_REMINDED')).toHaveLength(7);
    const reminders = () => p().campEmail.findMany({ where: { campId: camp, kind: 'SCHOOL_REMINDER' }, orderBy: { recipient: 'asc' } });
    expect((await reminders()).map((e) => e.recipient)).toEqual(['head@rem.test', 'office@rem.test']);
    expect(await p().campSchoolReminder.findUniqueOrThrow({ where: { campId_schoolId: { campId: camp, schoolId: school } } })).toMatchObject({ reminderCount: 1 });
    // After the interval: the service called concurrently (as two instances would) reminds once more, again once.
    await p().campSchoolReminder.update({ where: { campId_schoolId: { campId: camp, schoolId: school } }, data: { lastRemindedAt: new Date(Date.now() - 21 * 3600_000) } });
    const service = ctx.app.get(CampInvitationsService);
    const caller = { id: ctx.ids.admin, role: 'ADMIN' } as any;
    const again = await Promise.all(Array.from({ length: 6 }, () => service.remindSchools({ campId: camp }, caller)));
    expect(again.reduce((n, r) => n + r.schools, 0)).toBe(1);
    expect(await reminders()).toHaveLength(4);
    expect(await p().campSchoolReminder.findUniqueOrThrow({ where: { campId_schoolId: { campId: camp, schoolId: school } } })).toMatchObject({ reminderCount: 2 });
  });

  it('a notice across camps is in the history of EACH of its camps (and of no other), with consistent counts and e-mail history', async () => {
    const j = await inv(ctx.ids.studentJunior, physicsCamp);
    const j2 = await inv(ctx.ids.studentJunior2, mixedCamp);
    const res = (await http().post(`${A}/notify`).set(bearer(admin)).send({ invitationIds: [j.id, j2.id], schools: true, emails: ['multi@example.org'], requestKey: randomUUID() }).expect(201)).body;
    expect(res).toMatchObject({ students: 2, emails: 1, pending: 0 });
    expect((await p().campNoticeCamp.findMany({ where: { noticeId: res.noticeId } })).map((c) => c.campId).sort()).toEqual([physicsCamp, mixedCamp].sort());
    const listed = async (campId: string) => (await http().get(`${A}/notices`).query({ campId }).set(bearer(admin)).expect(200)).body.map((n: any) => n.id);
    expect(await listed(physicsCamp)).toContain(res.noticeId);
    expect(await listed(mixedCamp)).toContain(res.noticeId);
    const other = (await p().camp.findFirstOrThrow({ where: { campName: 'Maths Camp Later' } })).id;
    expect(await listed(other)).not.toContain(res.noticeId);
    const entry = (await http().get(`${A}/notices`).set(bearer(admin)).expect(200)).body.find((n: any) => n.id === res.noticeId);
    expect(entry.campIds).toEqual([physicsCamp, mixedCamp].sort());
    // Its e-mails (for two camps, so without a single campId) are in each camp's e-mail history, and in no other.
    const mails = await emails({ noticeId: res.noticeId });
    const multi = mails.find((m) => m.recipient === 'multi@example.org')!;
    expect(multi.campId).toBeNull();
    for (const campId of [physicsCamp, mixedCamp]) {
      expect((await http().get(`${A}/emails`).query({ campId }).set(bearer(admin)).expect(200)).body.map((e: any) => e.id)).toContain(multi.id);
    }
    expect((await http().get(`${A}/emails`).query({ campId: other }).set(bearer(admin)).expect(200)).body.map((e: any) => e.id)).not.toContain(multi.id);
    // The school (student.j and student.j2 are both of it) gets one letter listing both camps.
    const schoolMail = mails.find((m) => m.schoolId === jSchool)!;
    expect((schoolMail.attach as any).schoolLetter.camps.map((c: any) => c.name).sort()).toEqual(['Olympiad December Camp 2026', 'Physics December Camp 2026']);
    // The dashboard counts the notice in each of its camps.
    for (const campId of [physicsCamp, mixedCamp]) {
      expect((await http().get(`${A}/dashboard`).query({ campId }).set(bearer(admin)).expect(200)).body.shared.emails).toBeGreaterThanOrEqual(1);
    }
    expect((await http().get(`${A}/dashboard`).query({ campId: other }).set(bearer(admin)).expect(200)).body.shared).toEqual({ schools: 0, users: 0, emails: 0 });
  });

  it('a large notice is queued one recipient at a time: a crash, a failure and concurrent workers never lose or duplicate anything', async () => {
    const notices = ctx.app.get(CampNoticesService);
    const mailer = ctx.app.get(CampMailerService);
    const bigCamp = (await p().camp.findFirstOrThrow({ where: { campName: 'Physics Camp Big School' } })).id;
    const coachId = (await p().user.findUniqueOrThrow({ where: { username: 'mentor.j' } })).id;
    const key = randomUUID();
    // The request ends right after stage 1 (as if the process stopped): the notice and its recipients exist, nothing is queued.
    notices.deferQueueing = true;
    let res: any;
    try {
      res = (await http().post(`${A}/notify`).set(bearer(admin)).send({
        campId: bigCamp, schools: true, userIds: [coachId], emails: ['one@example.org', 'two@example.org', 'fail@example.org'], requestKey: key,
      }).expect(201)).body;
    } finally { notices.deferQueueing = false; }
    expect(res).toMatchObject({ students: 31, schools: 1, users: 1, emails: 3, pending: 5 });
    expect(await p().campEmail.count({ where: { noticeId: res.noticeId } })).toBe(0);
    // The same request again (a retry): the first answer, no second notice.
    const replay = (await http().post(`${A}/notify`).set(bearer(admin)).send({ campId: bigCamp, schools: true, userIds: [coachId], emails: ['one@example.org', 'two@example.org', 'fail@example.org'], requestKey: key }).expect(201)).body;
    expect(replay).toMatchObject({ noticeId: res.noticeId, repeated: true, pending: 5 });
    expect(await p().campNotice.count({ where: { requestKey: key } })).toBe(1);
    // The worker, twice at once, while one recipient's queueing fails: the others are queued once each.
    const original = mailer.queue.bind(mailer);
    const spy = vi.spyOn(mailer, 'queue').mockImplementation(async (tx, brand, a) => {
      if (a.recipient === 'fail@example.org') throw new Error('mail outbox unavailable');
      return original(tx, brand, a);
    });
    try {
      await Promise.all([notices.drainNotices(), notices.drainNotices()]);
    } finally { spy.mockRestore(); }
    const recipients = () => p().campNoticeRecipient.findMany({ where: { noticeId: res.noticeId }, orderBy: { email: 'asc' } });
    const failed = (await recipients()).find((r) => r.email === 'fail@example.org')!;
    expect(failed).toMatchObject({ queuedAt: null });
    expect(failed.attempts).toBeGreaterThanOrEqual(1);
    expect(failed.lastError).toContain('mail outbox unavailable');
    expect(await p().campEmail.count({ where: { noticeRecipientId: failed.id } })).toBe(0);   // nothing half-queued
    expect((await p().campNotice.findUniqueOrThrow({ where: { id: res.noticeId } })).queuedAt).toBeNull();
    // The worker's next tick retries it; then the notice is complete. Further runs queue nothing more.
    expect(await notices.drainNotices()).toBe(1);
    expect(await notices.drainNotices()).toBe(0);
    expect((await p().campNotice.findUniqueOrThrow({ where: { id: res.noticeId } })).queuedAt).not.toBeNull();
    // Exactly: the school 2 e-mails (31 letters: 30 + 1), each address 2, the coach 2 and ONE notification.
    const byRecipient = await p().campEmail.groupBy({ by: ['recipient'], where: { noticeId: res.noticeId }, _count: { _all: true } });
    expect(Object.fromEntries(byRecipient.map((g) => [g.recipient, g._count._all]))).toEqual({
      'head@big.test': 2, 'one@example.org': 2, 'two@example.org': 2, 'fail@example.org': 2, 'mentor.j@test.local': 2,
    });
    expect(await p().notification.count({ where: { userId: coachId, type: 'camp.notice.shared', data: { path: ['noticeId'], equals: res.noticeId } } })).toBe(1);
    // The database itself refuses a second e-mail for the same recipient, address and part.
    const one = (await p().campEmail.findFirstOrThrow({ where: { noticeId: res.noticeId, recipient: 'one@example.org', part: 1 } }));
    await expect(p().campEmail.create({ data: { kind: 'NOTICE', recipient: 'one@example.org', deliveryId: randomUUID(), noticeId: res.noticeId, noticeRecipientId: one.noticeRecipientId, part: 1 } })).rejects.toThrow();
    // A recipient withdrawn before it was queued is never queued; the notice still completes.
    notices.deferQueueing = true;
    let late: any;
    try {
      late = (await http().post(`${A}/notify`).set(bearer(admin)).send({ campId: bigCamp, userIds: [coachId], message: 'Withdrawn before queueing.', requestKey: randomUUID() }).expect(201)).body;
    } finally { notices.deferQueueing = false; }
    const r = await p().campNoticeRecipient.findFirstOrThrow({ where: { noticeId: late.noticeId } });
    await http().post(`${A}/notices/recipients/${r.id}/withdraw`).set(bearer(admin)).expect(201);
    expect(await notices.drainNotices({ noticeId: late.noticeId })).toBe(0);
    expect(await p().campEmail.count({ where: { noticeId: late.noticeId } })).toBe(0);
    expect(await p().notification.count({ where: { type: 'camp.notice.shared', data: { path: ['noticeId'], equals: late.noticeId } } })).toBe(0);
  });
});
