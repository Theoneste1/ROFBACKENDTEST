/**
 * Documents on an administrator's e-mail (owner 2026-12-23: "there is no where to attach the document when I am going
 * to send an email"): upload with POST /admin/email/attachments, send with attachmentIds; only the sender's own
 * uploads; at most 5.
 */
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

describe('Bulk e-mail attachments (e2e)', () => {
  let ctx: TestContext;
  let admin = '';
  const http = () => ctx.http();
  const upload = (token: string, name = 'Physics pre-work.pdf') => http().post('/api/v1/admin/email/attachments').set(bearer(token)).attach('file', PDF, name);
  const send = (token: string, key: string, attachmentIds: string[]) => http().post('/api/v1/admin/email/send').set(bearer(token)).send({
    idempotencyKey: `attach-${key}`, recipientMode: 'EXPLICIT', recipientUserIds: [ctx.ids.studentJunior2], subject: 'Physics Olympiad pre-work', body: 'Hello all, the pre-work is attached.', attachmentIds,
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
  });
  afterAll(async () => { await ctx?.app.close(); });

  it('an administrator uploads a document and sends it with the e-mail', async () => {
    const f = (await upload(admin).expect(201)).body;
    expect(f).toMatchObject({ name: 'Physics pre-work.pdf', mimeType: 'application/pdf' });
    const job = (await send(admin, 'one', [f.id]).expect(201)).body;
    const stored = await ctx.prisma.emailJob.findUniqueOrThrow({ where: { id: job.id }, include: { attachments: { include: { file: true } } } });
    expect(stored.attachments.map((a) => a.file.originalName)).toEqual(['Physics pre-work.pdf']);
  });

  it('no file → a clear message; only the sender\'s own uploads; at most 5', async () => {
    expect((await http().post('/api/v1/admin/email/attachments').set(bearer(admin)).expect(400)).body.code).toBe('FILE_REQUIRED');
    // A document someone else uploaded for an e-mail.
    const theirs = await ctx.prisma.fileObject.create({ data: { storageKey: `test/others-${Date.now()}.pdf`, purpose: 'EMAIL_ATTACHMENT', originalName: 'theirs.pdf', mimeType: 'application/pdf', size: PDF.length, sha256: 'x'.repeat(64), uploadedById: ctx.ids.mentorJunior } });
    expect((await send(admin, 'not-mine', [theirs.id]).expect(400)).body.code).toBe('INVALID_FILES');
    const six = await Promise.all(Array.from({ length: 6 }, (_, i) => upload(admin, `doc-${i}.pdf`).expect(201).then((r) => r.body.id as string)));
    await send(admin, 'six', six).expect(400);
  });

  it('only those who may send e-mails can upload', async () => {
    const student = await login(ctx, 'student.j');
    await upload(student).expect(403);
  });
});
