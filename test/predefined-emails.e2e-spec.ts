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
  it('groups (owner 2026-12-09): Administrators by default, a coach only with group access; students by level, staff, schools, subscribers', async () => {
    await http().get(`${S}/groups`).set(bearer(coach)).expect(403);
    const coachRow = (await http().get(`${A}/sender-candidates`).query({ q: 'mentor.j' }).set(bearer(admin)).expect(200)).body.data.find((u: { username: string }) => u.username === 'mentor.j');
    await http().post(`${A}/group-senders`).set(bearer(admin)).send({ userId: ctx.ids.studentJunior, reason: 'Not allowed' }).expect(403);
    const granted = (await http().post(`${A}/group-senders`).set(bearer(admin)).send({ userId: coachRow.id, reason: 'Sends to the teachers' }).expect(201)).body.data;
    expect(granted).toEqual([expect.objectContaining({ user: expect.objectContaining({ username: 'mentor.j' }) })]);
    await http().post(`${A}/group-senders`).set(bearer(admin)).send({ userId: coachRow.id, reason: 'Again' }).expect(409);
    // Group access is its own permission: the coach's sending access is not group access, and the reverse.
    expect((await http().get(`${A}/senders`).set(bearer(admin)).expect(200)).body.data.map((x: { overrideId: string }) => x.overrideId)).not.toContain(granted[0].overrideId);

    await p().subscriber.createMany({ data: [
      { email: 'news.reader@example.org', fullName: 'News Reader', source: 'WEBSITE', status: 'ACTIVE' },
      { email: 'gone.reader@example.org', fullName: 'Gone Reader', source: 'WEBSITE', status: 'UNSUBSCRIBED', unsubscribedAt: new Date() },
    ] });
    const groups = (await http().get(`${S}/groups`).set(bearer(coach)).expect(200)).body.data as Array<{ key: string; label: string; count: number }>;
    expect(groups.map((g) => g.key)).toEqual(['ALL_PEOPLE', 'STUDENTS', 'STUDENTS_JUNIOR', 'STUDENTS_MIDDLE', 'STUDENTS_SENIOR', 'TEACHERS', 'COACHES', 'HEAD_COACHES',
      'ROF_STAFF', 'ADMINISTRATORS', 'REGISTERED_SCHOOLS', 'ALL_SCHOOLS', 'SUBSCRIBERS']);
    const count = (k: string) => groups.find((g) => g.key === k)!.count;
    expect([count('STUDENTS'), count('STUDENTS_JUNIOR'), count('STUDENTS_MIDDLE'), count('STUDENTS_SENIOR'), count('SUBSCRIBERS')]).toEqual([3, 2, 0, 1, 1]);
    const addresses = async (k: string) => (await http().get(`${S}/groups/${k}/addresses`).set(bearer(coach)).expect(200)).body.addresses;
    expect(await addresses('STUDENTS_SENIOR')).toEqual([{ email: 'student.s@test.local', name: 'student.s Test', source: 'STUDENTS_SENIOR' }]);
    expect((await addresses('TEACHERS')).map((a: { email: string }) => a.email)).toContain('main.teacher@school.rw');
    expect((await addresses('ALL_SCHOOLS')).map((a: { email: string }) => a.email)).toContain('gs.predefined@school.rw');
    expect((await addresses('ALL_SCHOOLS')).map((a: { email: string }) => a.email)).not.toContain('old@school.rw');
    expect((await addresses('REGISTERED_SCHOOLS')).map((a: { email: string }) => a.email).sort()).toEqual(['GS.Predefined@school.rw', 'head@school.rw', 'main.teacher@school.rw']);
    const subs = await addresses('SUBSCRIBERS');
    expect(subs).toEqual([expect.objectContaining({ email: 'news.reader@example.org', source: 'SUBSCRIBERS', subscriberId: expect.any(String) })]);
    await http().get(`${S}/groups/NOT_A_GROUP/addresses`).set(bearer(coach)).expect(400);

    // A subscriber gets the e-mail as previewed plus their unsubscribe line; nobody else gets one.
    const wrong = await http().post(`${S}/${emailId}/send`).set(bearer(coach)).send({ idempotencyKey: randomUUID(), recipients: [{ email: 'someone.else@example.org', subscriberId: subs[0].subscriberId }] });
    expect([wrong.status, Object.keys(wrong.body.errors ?? {})]).toEqual([422, ['recipients[0].subscriberId']]);
    const before = inbox.length;
    await http().post(`${S}/${emailId}/send`).set(bearer(coach)).send({
      idempotencyKey: randomUUID(), recipients: [{ email: subs[0].email, subscriberId: subs[0].subscriberId }, { email: 'student.s@test.local' }],
    }).expect(201);
    await drain();
    const got = inbox.slice(before);
    const toSub = got.find((m) => m.to[0] === 'news.reader@example.org')!;
    const toStudent = got.find((m) => m.to[0] === 'student.s@test.local')!;
    expect(toSub.html).toContain('P.O. Box 7150 | Kigali, Rwanda');
    expect(toSub.html).toContain('>Unsubscribe</a>');
    expect(toSub.text).toContain('Unsubscribe:');
    expect(toStudent.html).not.toContain('Unsubscribe');
  });

  it('the signature (owner 2026-12-09): one for every predefined e-mail, set by Administrators, in the preview and the e-mail', async () => {
    await http().get(`${A}/signature`).set(bearer(coach)).expect(403);
    expect((await http().get(`${A}/signature`).set(bearer(admin)).expect(200)).body).toEqual({ signature: '', updatedAt: null, updatedBy: null });
    const long = await http().put(`${A}/signature`).set(bearer(admin)).send({ signature: 'x'.repeat(1001) });
    expect([long.status, Object.keys(long.body.errors ?? {})]).toEqual([422, ['signature']]);
    const saved = (await http().put(`${A}/signature`).set(bearer(admin)).send({ signature: 'Kind regards,\nThe ROC team\nroc@rof.rw' }).expect(200)).body;
    expect(saved).toMatchObject({ signature: 'Kind regards,\nThe ROC team\nroc@rof.rw', updatedBy: 'admin Test' });

    const preview = (await http().post(`${S}/preview`).set(bearer(coach)).send({ subject: 'S', body: 'Hello.' }).expect(200)).body;
    expect(preview.html).toContain('Kind regards,<br>The ROC team<br><a href="mailto:roc@rof.rw"');
    expect(preview.text).toContain('Kind regards,\nThe ROC team\nroc@rof.rw');
    const trial = (await http().post(`${S}/preview`).set(bearer(admin)).send({ subject: 'S', body: 'Hello.', signature: 'Another signature' }).expect(200)).body;
    expect(trial.html).toContain('Another signature');
    expect(trial.html).not.toContain('The ROC team');

    const before = inbox.length;
    await http().post(`${S}/${emailId}/send`).set(bearer(coach)).send({ idempotencyKey: randomUUID(), recipients: [{ email: 'signed@example.org' }] }).expect(201);
    await drain();
    expect(inbox.slice(before).find((m) => m.to[0] === 'signed@example.org')!.html).toContain('The ROC team');
    expect(await p().auditLog.count({ where: { action: 'PREDEFINED_EMAIL_SIGNATURE_UPDATED' } })).toBe(1);
    // Cleared: no signature block.
    await http().put(`${A}/signature`).set(bearer(admin)).send({ signature: '' }).expect(200);
    expect((await http().post(`${S}/preview`).set(bearer(admin)).send({ subject: 'S', body: 'Hello.' }).expect(200)).body.html).not.toContain('The ROC team');
  });

  it('a large sending (owner 2026-12-09: whole groups): 3,000 addresses in one request are accepted (bodies up to 2 MB), 10,001 are refused', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ email: `group.member.${i}@example.org`, name: `Member ${i}` }));
    const sent = (await http().post(`${S}/${emailId}/send`).set(bearer(admin)).send({ idempotencyKey: randomUUID(), recipients: many }).expect(201)).body;
    expect(sent.total).toBe(3000);
    const tooMany = Array.from({ length: 10_001 }, (_, i) => ({ email: `m${i}@ex.org` }));
    const refused = await http().post(`${S}/${emailId}/send`).set(bearer(admin)).send({ idempotencyKey: randomUUID(), recipients: tooMany });
    expect([refused.status, refused.body.errors?.recipients]).toEqual([422, 'At most 10000 addresses at a time. Send in several parts.']);
    // Not delivered here (thousands of fake addresses): the outbox would send them gradually.
    await p().emailDelivery.deleteMany({ where: { jobId: sent.id } });
  });
  it('custom groups (owner 2026-12-09): an Administrator makes a group with the people they want; group senders use it', async () => {
    const G = `${A}/custom-groups`;
    await http().get(G).set(bearer(coach)).expect(403);
    await http().post(G).set(bearer(admin)).send({ name: '  ' }).expect(422);
    const g = (await http().post(G).set(bearer(admin)).send({ name: 'Olympiad camp helpers', description: 'Teachers and parents who help at the camp' }).expect(201)).body;
    expect(g).toMatchObject({ name: 'Olympiad camp helpers', description: 'Teachers and parents who help at the camp', memberCount: 0, updatedBy: 'admin Test' });
    const dup = await http().post(G).set(bearer(admin)).send({ name: 'OLYMPIAD CAMP HELPERS' });
    expect([dup.status, dup.body.code]).toEqual([409, 'GROUP_NAME_TAKEN']);

    // People from the LMS (students too), and typed addresses; once each.
    const student = (await http().get(`${A}/accounts`).query({ q: 'student.j2' }).set(bearer(admin)).expect(200)).body.data.find((u: { username: string }) => u.username === 'student.j2');
    expect(student).toMatchObject({ role: 'STUDENT', email: 'student.j2@test.local' });
    const bad = await http().post(`${G}/${g.id}/members`).set(bearer(admin)).send({ members: [{ email: 'not-an-address' }] });
    expect([bad.status, Object.keys(bad.body.errors ?? {})]).toEqual([422, ['members[0].email']]);
    const added = (await http().post(`${G}/${g.id}/members`).set(bearer(admin)).send({ members: [
      { userId: student.id }, { email: 'parent.helper@example.org', name: 'A Parent' }, { email: 'PARENT.HELPER@example.org' },
    ] }).expect(201)).body;
    expect(added).toMatchObject({ added: 2, alreadyIn: 0, group: { memberCount: 2 } });
    expect((await http().post(`${G}/${g.id}/members`).set(bearer(admin)).send({ members: [{ userId: student.id }] }).expect(201)).body).toMatchObject({ added: 0, alreadyIn: 1 });

    // An account member always gets its current e-mail; an inactive account is skipped.
    await p().user.update({ where: { id: student.id }, data: { email: 'student.j2.new@test.local' } });
    const key = `custom:${g.id}`;
    const groups = (await http().get(`${S}/groups`).set(bearer(coach)).expect(200)).body.data;
    expect(groups.find((x: { key: string }) => x.key === key)).toEqual({ key, label: 'Olympiad camp helpers', count: 2, custom: true, description: 'Teachers and parents who help at the camp' });
    const addresses = (await http().get(`${S}/groups/${key}/addresses`).set(bearer(coach)).expect(200)).body.addresses;
    expect(addresses.map((a: { email: string; source: string }) => `${a.email}|${a.source}`).sort()).toEqual([`parent.helper@example.org|${key}`, `student.j2.new@test.local|${key}`]);
    await p().user.update({ where: { id: student.id }, data: { isActive: false } });
    expect((await http().get(`${S}/groups/${key}/addresses`).set(bearer(coach)).expect(200)).body.addresses.map((a: { email: string }) => a.email)).toEqual(['parent.helper@example.org']);
    const members = (await http().get(`${G}/${g.id}/members`).set(bearer(admin)).expect(200)).body.members;
    expect(members.find((m: { userId: string | null }) => m.userId === student.id)).toMatchObject({ email: 'student.j2.new@test.local', active: false, role: 'STUDENT' });
    await p().user.update({ where: { id: student.id }, data: { isActive: true, email: 'student.j2@test.local' } });

    // Sent like any group.
    await http().post(`${S}/${emailId}/send`).set(bearer(coach)).send({ idempotencyKey: randomUUID(), recipients: addresses.map((x: { email: string; name: string | null }) => ({ email: x.email, ...(x.name && { name: x.name }) })) }).expect(201);

    // Renamed, a member removed, then deleted.
    expect((await http().patch(`${G}/${g.id}`).set(bearer(admin)).send({ name: 'Camp helpers 2027' }).expect(200)).body.name).toBe('Camp helpers 2027');
    const parent = members.find((m: { email: string }) => m.email === 'parent.helper@example.org');
    expect((await http().delete(`${G}/${g.id}/members/${parent.id}`).set(bearer(admin)).expect(200)).body.group.memberCount).toBe(1);
    await http().delete(`${G}/${g.id}`).set(bearer(admin)).expect(200);
    await http().get(`${S}/groups/${key}/addresses`).set(bearer(coach)).expect(404);
    expect((await http().get(`${S}/groups`).set(bearer(coach)).expect(200)).body.data.some((x: { key: string }) => x.key === key)).toBe(false);
    expect((await p().auditLog.findMany({ where: { action: { startsWith: 'EMAIL_GROUP' } } })).map((a) => a.action).sort())
      .toEqual(['EMAIL_GROUP_CREATED', 'EMAIL_GROUP_DELETED', 'EMAIL_GROUP_MEMBERS_ADDED', 'EMAIL_GROUP_MEMBERS_ADDED', 'EMAIL_GROUP_MEMBER_REMOVED', 'EMAIL_GROUP_UPDATED']);
  });
});
