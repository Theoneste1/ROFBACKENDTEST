/**
 * Predefined e-mails (owner 2026-12-09), end to end, through the real Resend SDK to a fake Resend API (as
 * email-delivery.e2e-spec.ts):
 *  - Administrators (email.bulkSend) write an e-mail, attach a document, preview it under the ROF letterhead;
 *  - they choose who may send (one person at a time; never a student; no duplicate grant; revocable);
 *  - a chosen coach sees a directory school's addresses (directory e-mails, teachers — main first —, the current
 *    edition's registration people; phones never; once each), people, and sends to the final list: malformed addresses
 *    refused by position, duplicates once, the e-mail's document and the sender's extra one attached to every e-mail;
 *  - the same idempotency key never sends twice; sendings: one's own (Administrators: all); audit without addresses.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { EmailWorker } from '../src/email/email.worker.js';
import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

interface Received { to: string[]; subject: string; html: string; text: string; attachments: Array<{ filename: string; bytes: number }> }

const API_KEY = 're_test_e2e_key_pe';

vi.hoisted(() => {
  Object.assign(process.env, {
    RESEND_API_KEY: 're_test_e2e_key_pe', EMAIL_MAX_PER_SECOND: '100', EMAIL_REDIRECT_TO: '',
    EMAIL_FROM: 'Rwanda Olympiad Foundation <info@rof.test>', APP_URL: 'https://lms.rof.test',
  });
});

describe('Predefined e-mails (e2e)', () => {
  let ctx: TestContext;
  let admin: string, coach: string, student: string;
  let worker: EmailWorker;
  let server: Server;
  const inbox: Received[] = [];
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const A = '/api/v1/admin/predefined-emails';
  const S = '/api/v1/predefined-emails';
  const drain = async () => { while ((await worker.processBatch()) > 0) { /* keep sending */ } };
  const size = (c: unknown) => (typeof c === 'string' ? Buffer.from(c, 'base64').length : Array.isArray((c as { data?: number[] })?.data) ? (c as { data: number[] }).data.length : -1);

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (req.headers.authorization !== `Bearer ${API_KEY}`) return res.writeHead(401).end('{}');
        const m = JSON.parse(raw) as { to: string | string[]; subject: string; html?: string; text: string; attachments?: Array<{ filename: string; content: unknown }> };
        inbox.push({
          to: [m.to].flat(), subject: m.subject, html: m.html ?? '', text: m.text,
          attachments: (m.attachments ?? []).map((a) => ({ filename: a.filename, bytes: size(a.content) })),
        });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: `resend-${inbox.length}` }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.RESEND_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    student = await login(ctx, 'student.j');
    worker = ctx.app.get(EmailWorker);
  });

  afterAll(async () => {
    for (const k of ['RESEND_API_KEY', 'RESEND_BASE_URL', 'EMAIL_MAX_PER_SECOND', 'APP_URL']) process.env[k] = '';
    await ctx?.app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  let emailId: string;

  it('Administrators write an e-mail, attach a document, and preview it under the ROF letterhead; others cannot manage', async () => {
    await http().get(A).set(bearer(coach)).expect(403);
    const bad = await http().post(A).set(bearer(admin)).send({ name: ' ', subject: 'S', body: 'B' });
    expect([bad.status, bad.body.errors?.name]).toEqual([422, 'Give a name (up to 120 characters).']);
    const created = (await http().post(A).set(bearer(admin)).send({
      name: 'ROC 2027 Q&A', subject: 'Rwanda Olympiad Competition 2027: questions and answers',
      body: '# Rwanda Olympiad Competition 2027 Q&A\n\n## Dates\n\n| Date | Event |\n|---|---|\n| 15 January 2027 | Round 1 |\n\nRegister: https://lms.rwandaolympiadfoundation.org/competitions/register',
    }).expect(201)).body;
    emailId = created.id;
    expect(created).toMatchObject({ name: 'ROC 2027 Q&A', isActive: true, attachments: [], updatedBy: 'admin Test' });

    const withDoc = (await http().post(`${A}/${emailId}/attachments`).set(bearer(admin)).attach('file', PDF, 'ROC 2027 Q&A.pdf').expect(201)).body;
    expect(withDoc.attachments).toEqual([expect.objectContaining({ name: 'ROC 2027 Q&A.pdf', mimeType: 'application/pdf', size: PDF.length })]);
    await http().post(`${A}/${emailId}/attachments`).set(bearer(admin)).attach('file', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0x90)]), 'x.pdf').expect(415);

    const preview = (await http().post(`${S}/preview`).set(bearer(admin)).send({ subject: created.subject, body: created.body }).expect(200)).body;
    expect(preview.html).toContain('https://lms.rof.test/logo.png');
    expect(preview.html).toContain('17 KN 16 Ave, Kigali, Nyarugenge District');
    expect(preview.html).toContain('<th');
    expect(preview.html).toContain('href="https://lms.rwandaolympiadfoundation.org/competitions/register"');
    expect(preview.text).toContain('15 January 2027 | Round 1');

    // An archived e-mail is not offered to senders; restored, it is.
    await http().patch(`${A}/${emailId}`).set(bearer(admin)).send({ isActive: false }).expect(200);
    expect((await http().get(S).set(bearer(admin)).expect(200)).body.data.map((e: { id: string }) => e.id)).not.toContain(emailId);
    await http().patch(`${A}/${emailId}`).set(bearer(admin)).send({ isActive: true }).expect(200);
  });

  it('an Administrator chooses who may send: a coach yes (once), a student never; access can be removed', async () => {
    await http().get(S).set(bearer(coach)).expect(403);
    const found = (await http().get(`${A}/sender-candidates`).query({ q: 'mentor.j' }).set(bearer(admin)).expect(200)).body.data;
    const coachRow = found.find((u: { username: string }) => u.username === 'mentor.j');
    expect(coachRow).toMatchObject({ role: 'MENTOR' });
    expect((await http().get(`${A}/sender-candidates`).query({ q: 'student' }).set(bearer(admin)).expect(200)).body.data).toEqual([]);

    const granted = (await http().post(`${A}/senders`).set(bearer(admin)).send({ userId: coachRow.id, reason: 'Sends the ROC 2027 Q&A' }).expect(201)).body.data;
    expect(granted).toEqual([expect.objectContaining({ user: expect.objectContaining({ username: 'mentor.j', role: 'MENTOR' }), reason: 'Sends the ROC 2027 Q&A', grantedBy: 'admin Test' })]);
    await http().post(`${A}/senders`).set(bearer(admin)).send({ userId: coachRow.id, reason: 'Again' }).expect(409);
    await http().post(`${A}/senders`).set(bearer(admin)).send({ userId: ctx.ids.studentJunior, reason: 'Not allowed' }).expect(403);
    await http().get(S).set(bearer(student)).expect(403);
    expect((await http().get(S).set(bearer(coach)).expect(200)).body.data.map((e: { id: string }) => e.id)).toContain(emailId);
    // The coach sends but does not manage.
    await http().patch(`${A}/${emailId}`).set(bearer(coach)).send({ name: 'x' }).expect(403);

    // Removed, then given again for the tests below.
    await http().delete(`${A}/senders/${granted[0].overrideId}`).set(bearer(admin)).expect(200);
    await http().get(S).set(bearer(coach)).expect(403);
    await http().post(`${A}/senders`).set(bearer(admin)).send({ userId: coachRow.id, reason: 'Sends the ROC 2027 Q&A' }).expect(201);
    await http().get(S).set(bearer(coach)).expect(200);
  });

  it('a school\'s addresses: directory e-mails, teachers (main first), the current registration\'s people — once each, never a phone', async () => {
    const school = await p().school.create({ data: { name: 'GS Predefined', code: '770701', location: 'Gasabo', province: 'Kigali City', district: 'Gasabo', sector: 'Remera', source: 'OFFICIAL_LIST' } });
    await p().schoolContact.createMany({
      data: [
        { schoolId: school.id, type: 'EMAIL', value: 'gs.predefined@school.rw', isPrimary: true },
        { schoolId: school.id, type: 'EMAIL', value: 'old@school.rw', removedAt: new Date() },
        { schoolId: school.id, type: 'PHONE', value: '+250788999000' },
      ],
    });
    const teacher = await p().user.create({ data: { username: 'pe.teacher', firstName: 'Main', lastName: 'Teacher', email: 'main.teacher@school.rw', role: 'TEACHER', activatedAt: new Date() } });
    await p().teacherSchoolAssignment.create({ data: { teacherId: teacher.id, schoolId: school.id, role: 'PRIMARY' } });
    const edition = await p().competitionEdition.create({ data: { year: 2093, name: 'ROC 2093', status: 'OPEN', registrationOpensAt: new Date(Date.now() - 86_400_000), registrationClosesAt: new Date(Date.now() + 86_400_000) } });
    await p().competitionRegistration.create({
      data: {
        editionId: edition.id, reference: 'ROC93-000001', sequence: 1, schoolId: school.id, schoolKey: `id:${school.id}`, schoolName: school.name, schoolCode: '770701',
        schoolProvince: 'Kigali City', schoolDistrict: 'Gasabo', schoolSector: 'Remera', schoolType: 'PUBLIC',
        contactFirstName: 'Aline', contactLastName: 'Uwase', contactEmail: 'GS.Predefined@school.rw', contactPhone: '+250788000001', contactRole: 'DIRECTOR_OF_STUDIES',
        headTeacherFirstName: 'Jean', headTeacherLastName: 'Habimana', headTeacherEmail: 'head@school.rw', headTeacherPhone: '+250788000002',
        coordinatorFirstName: 'Main', coordinatorLastName: 'Teacher', coordinatorEmail: 'main.teacher@school.rw', coordinatorPhone: '+250788000003', coordinatorTestDeliveryEmail: 'tests@school.rw',
        primaryP5P6: 0, juniorS1S3: 10, seniorS4S5: 5, totalStudents: 15, idempotencyKey: randomUUID(), requestHash: 'x', response: {},
      },
    });

    const list = (await http().get(`${S}/schools`).query({ q: '770701' }).set(bearer(coach)).expect(200)).body;
    expect(list.data).toEqual([expect.objectContaining({ id: school.id, name: 'GS Predefined', registered: true, emailCount: 2 })]);
    expect((await http().get(`${S}/schools`).query({ q: '770701', registered: 'false' }).set(bearer(coach)).expect(200)).body.data).toEqual([]);

    const addr = (await http().get(`${S}/schools/${school.id}/addresses`).set(bearer(coach)).expect(200)).body;
    expect(addr.addresses).toEqual([
      { email: 'gs.predefined@school.rw', name: 'GS Predefined', source: 'SCHOOL' },
      { email: 'main.teacher@school.rw', name: 'Main Teacher', source: 'MAIN_TEACHER' },
      { email: 'head@school.rw', name: 'Jean Habimana', source: 'HEAD_TEACHER' },
    ]);
    expect(JSON.stringify(addr)).not.toContain('+250');

    const people = (await http().get(`${S}/people`).query({ q: 'mentor.s' }).set(bearer(coach)).expect(200)).body.data;
    expect(people).toEqual([expect.objectContaining({ email: 'mentor.s@test.local', role: 'MENTOR' })]);
    expect((await http().get(`${S}/people`).query({ q: 'student.j' }).set(bearer(coach)).expect(200)).body.data).toEqual([]);
  });

  it('sends to the final list once each, with the e-mail\'s document and the sender\'s extra one; never twice', async () => {
    const url = `${S}/${emailId}/send`;
    const bad = await http().post(url).set(bearer(coach)).send({ idempotencyKey: randomUUID(), recipients: [{ email: 'ok@school.rw' }, { email: 'not-an-address' }] });
    expect([bad.status, Object.keys(bad.body.errors ?? {})]).toEqual([422, ['recipients[1].email']]);

    // An extra document uploaded by someone else cannot be attached.
    const othersDoc = (await http().post(`${S}/attachments`).set(bearer(admin)).attach('file', PDF, 'admin.pdf').expect(201)).body;
    const refused = await http().post(url).set(bearer(coach)).send({ idempotencyKey: randomUUID(), recipients: [{ email: 'ok@school.rw' }], extraAttachmentIds: [othersDoc.id] });
    expect(refused.status).toBe(422);

    const extra = (await http().post(`${S}/attachments`).set(bearer(coach)).attach('file', PDF, 'Timetable.pdf').expect(201)).body;
    const key = randomUUID();
    const body = {
      idempotencyKey: key,
      recipients: [
        { email: 'gs.predefined@school.rw', name: 'GS Predefined' }, { email: 'GS.PREDEFINED@school.rw' }, { email: 'typed.person@example.org' },
        { email: 'main.teacher@school.rw' },
      ],
      extraAttachmentIds: [extra.id],
    };
    const sent = (await http().post(url).set(bearer(coach)).send(body).expect(201)).body;
    expect(sent).toMatchObject({ emailName: 'ROC 2027 Q&A', total: 3, attachments: ['ROC 2027 Q&A.pdf', 'Timetable.pdf'], sentBy: 'mentor.j Test', alreadyExisted: false });
    const again = (await http().post(url).set(bearer(coach)).send(body).expect(201)).body;
    expect(again).toMatchObject({ id: sent.id, alreadyExisted: true });

    await drain();
    const got = inbox.filter((m) => m.subject === 'Rwanda Olympiad Competition 2027: questions and answers');
    expect(got.map((m) => m.to[0]).sort()).toEqual(['gs.predefined@school.rw', 'main.teacher@school.rw', 'typed.person@example.org']);
    for (const m of got) {
      expect(m.html).toContain('P.O. Box 7150 | Kigali, Rwanda');
      expect(m.html).not.toContain('Hello');   // sent exactly as previewed
      expect(m.attachments).toEqual([{ filename: 'ROC 2027 Q&A.pdf', bytes: PDF.length }, { filename: 'Timetable.pdf', bytes: PDF.length }]);
    }

    const detail = (await http().get(`${S}/sendings/${sent.id}`).set(bearer(coach)).expect(200)).body;
    expect(detail).toMatchObject({ status: 'COMPLETED', total: 3, sent: 3, failed: 0 });
    expect(detail.deliveries.map((d: { status: string }) => d.status)).toEqual(['SENT', 'SENT', 'SENT']);

    // Sendings: one's own; Administrators see everyone's.
    expect((await http().get(`${S}/sendings`).set(bearer(coach)).expect(200)).body.data.map((s: { id: string }) => s.id)).toEqual([sent.id]);
    expect((await http().get(`${S}/sendings`).set(bearer(admin)).expect(200)).body.data.map((s: { id: string }) => s.id)).toContain(sent.id);
    const otherKey = randomUUID();
    const adminSent = (await http().post(url).set(bearer(admin)).send({ idempotencyKey: otherKey, recipients: [{ email: 'x@example.org' }] }).expect(201)).body;
    await http().get(`${S}/sendings/${adminSent.id}`).set(bearer(coach)).expect(404);
    // Someone else's idempotency key is not theirs to replay.
    await http().post(url).set(bearer(coach)).send({ idempotencyKey: otherKey, recipients: [{ email: 'x@example.org' }] }).expect(409);

    // The audit never holds an address or the text.
    const audit = await p().auditLog.findMany({ where: { action: { startsWith: 'PREDEFINED_EMAIL' } } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['PREDEFINED_EMAIL_CREATED', 'PREDEFINED_EMAIL_ATTACHMENT_ADDED', 'PREDEFINED_EMAIL_SENT']));
    expect(JSON.stringify(audit)).not.toMatch(/@school\.rw|@example\.org|Round 1/);
  });

  it('a removed document stays with the sendings that carried it (not cleaned up), and documents are served to senders', async () => {
    const e = (await http().get(A).set(bearer(admin)).expect(200)).body.data.find((x: { id: string }) => x.id === emailId);
    const doc = e.attachments[0];
    const file = await http().get(`${S}/${emailId}/attachments/${doc.id}`).set(bearer(coach)).buffer(true).expect(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    await http().delete(`${A}/${emailId}/attachments/${doc.id}`).set(bearer(admin)).expect(200);
    const fileId = (await p().emailJobAttachment.findFirstOrThrow({ where: { file: { originalName: 'ROC 2027 Q&A.pdf' } } })).fileId;
    await p().fileObject.update({ where: { id: fileId }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const { StorageService } = await import('../src/common/storage/storage.service.js');
    await ctx.app.get(StorageService).cleanupOrphans();
    expect(await p().fileObject.count({ where: { id: fileId } })).toBe(1);
  });
});
