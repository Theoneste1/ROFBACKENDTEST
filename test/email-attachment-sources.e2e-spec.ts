/**
 * Documents made when an e-mail is sent (owner 2026-12-11: camp letters attached as PDFs), end to end through the real
 * e-mail worker and Resend SDK to a fake Resend API (as predefined-emails.e2e-spec.ts):
 *  - a delivery naming a source gets that source's documents attached;
 *  - when the source cannot make them now (null, or it throws), the e-mail is NOT sent without them: it waits (still
 *    PENDING, retried later);
 *  - a delivery without a source is sent as before, with nothing attached.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerAttachmentSource } from '../src/email/attachment-sources.js';
import { EmailWorker } from '../src/email/email.worker.js';
import { createTestApp, type TestContext } from './helpers.js';

interface Received { to: string[]; subject: string; attachments: Array<{ filename: string; bytes: number }> }

const API_KEY = 're_test_e2e_key_as';

vi.hoisted(() => {
  Object.assign(process.env, {
    RESEND_API_KEY: 're_test_e2e_key_as', EMAIL_MAX_PER_SECOND: '100', EMAIL_REDIRECT_TO: '',
    EMAIL_FROM: 'Rwanda Olympiad Foundation <info@rof.test>', APP_URL: 'https://lms.rof.test',
  });
});

describe('E-mail documents made at send time (e2e)', () => {
  let ctx: TestContext;
  let worker: EmailWorker;
  let server: Server;
  const inbox: Received[] = [];
  const p = () => ctx.prisma;
  const size = (c: unknown) => (typeof c === 'string' ? Buffer.from(c, 'base64').length : Array.isArray((c as { data?: number[] })?.data) ? (c as { data: number[] }).data.length : -1);
  const delivery = (to: string, attachmentSource: string | null) => p().emailDelivery.create({
    data: { recipientEmail: to, subject: `For ${to}`, body: 'Hello', html: '<p>Hello</p>', attachmentSource },
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (req.headers.authorization !== `Bearer ${API_KEY}`) return res.writeHead(401).end('{}');
        const m = JSON.parse(raw) as { to: string | string[]; subject: string; attachments?: Array<{ filename: string; content: unknown }> };
        inbox.push({ to: [m.to].flat(), subject: m.subject, attachments: (m.attachments ?? []).map((a) => ({ filename: a.filename, bytes: size(a.content) })) });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: `resend-${inbox.length}` }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.RESEND_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    ctx = await createTestApp();
    worker = ctx.app.get(EmailWorker);
  });

  afterAll(async () => {
    for (const k of ['RESEND_API_KEY', 'RESEND_BASE_URL', 'EMAIL_MAX_PER_SECOND', 'APP_URL']) process.env[k] = '';
    await ctx?.app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('attaches the documents a source makes; waits when they cannot be made; sends the others as before', async () => {
    const ok = await delivery('letter@rof.test', 'test-letters');
    const later = await delivery('later@rof.test', 'test-letters');
    const broken = await delivery('broken@rof.test', 'test-broken');
    const plain = await delivery('plain@rof.test', null);
    registerAttachmentSource('test-letters', async (ids) => new Map(ids.map((id) => [id, id === later.id ? null : [
      { filename: 'ISHIMWE_ISAAC_Physics_December_Camp_2026.pdf', content: Buffer.from('%PDF-1.7 letter'), contentType: 'application/pdf' },
    ]])));
    registerAttachmentSource('test-broken', async () => { throw new Error('storage down'); });

    await worker.processBatch();

    const byTo = new Map(inbox.map((m) => [m.to[0], m]));
    expect(byTo.get('letter@rof.test')?.attachments).toEqual([{ filename: 'ISHIMWE_ISAAC_Physics_December_Camp_2026.pdf', bytes: 15 }]);
    expect(byTo.get('plain@rof.test')?.attachments).toEqual([]);
    expect(byTo.has('later@rof.test')).toBe(false);
    expect(byTo.has('broken@rof.test')).toBe(false);
    const state = async (id: string) => (await p().emailDelivery.findUniqueOrThrow({ where: { id } })).status;
    expect(await state(ok.id)).toBe('SENT');
    expect(await state(plain.id)).toBe('SENT');
    expect(await state(later.id)).toBe('PENDING');
    expect(await state(broken.id)).toBe('PENDING');
  });
});
