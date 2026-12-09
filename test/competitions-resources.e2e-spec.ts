/**
 * Competition resources (owner 2026-12-08), end to end.
 *
 *  - Managers (competitions.resources.manage: Administrators, Super Admins, Head Coaches, ROF Staff) create a resource
 *    with a question paper and an optional marking guide, edit it, replace or remove files (the old file stays as a
 *    version, and its stored file survives the orphan cleanup), publish, unpublish, archive and restore.
 *  - Viewers (every role) see and download PUBLISHED resources' current files only: drafts, archived resources and
 *    earlier versions are 404; there is no viewer route for versions.
 *  - Files: the real type from the bytes, 25 MB at most.
 */
import { randomUUID } from 'crypto';

import { StorageService } from '../src/common/storage/storage.service.js';
import { bearer, createTestApp, EXE, login, PDF, type TestContext } from './helpers.js';

const V = '/api/v1/competitions/resources';
const M = '/api/v1/admin/competitions/resources';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5e2b7c70000000049454e44ae426082', 'hex');

describe('Competitions: resources (e2e)', () => {
  let ctx: TestContext;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const t: Record<string, string> = {};
  let edition: string;

  const create = (who: string, fields: Record<string, string | number>, files: { paper?: [Buffer, string]; guide?: [Buffer, string] } = { paper: [PDF, 'paper.pdf'] }) => {
    const r = http().post(M).set(bearer(t[who]));
    for (const [k, v] of Object.entries(fields)) r.field(k, String(v));
    if (files.paper) r.attach('questionPaper', files.paper[0], files.paper[1]);
    if (files.guide) r.attach('markingGuide', files.guide[0], files.guide[1]);
    return r;
  };
  const base = { title: 'Model questions 2026', description: 'Algebra and geometry', category: 'PRIMARY', subject: 'MATHEMATICS', type: 'MODEL_QUESTIONS', academicYear: 2026 };
  const bin = (r: any) => r.buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.TEACHERS_ENABLED = 'true';
    ctx = await createTestApp();
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    for (const [username, role] of [['cr.hc', 'HEAD_COACH'], ['cr.rof', 'ROF_STAFF'], ['cr.teacher', 'TEACHER']] as const) {
      await p().user.create({ data: { username, firstName: 'Cr', lastName: role, email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } });
    }
    for (const [k, u] of [['ADMIN', 'admin'], ['HEAD_COACH', 'cr.hc'], ['ROF_STAFF', 'cr.rof'], ['TEACHER', 'cr.teacher'], ['STUDENT', 'student.j'], ['MENTOR', 'mentor.j']]) t[k] = await login(ctx, u);
    edition = (await p().competitionEdition.create({ data: { year: 2026, name: 'ROC 2026', status: 'CLOSED', registrationOpensAt: new Date('2026-01-01'), registrationClosesAt: new Date('2026-02-01') } })).id;
  }, 120_000);
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED;
    delete process.env.TEACHERS_ENABLED;
    await ctx?.app.close();
  });

  let draft: string, published: string;

  it('a manager creates a resource with both files; the response describes them', async () => {
    const res = await create('ADMIN', { ...base, status: 'DRAFT', editionId: edition }, { paper: [PDF, 'Paper 1.pdf'], guide: [PNG, 'guide.png'] }).expect(201);
    expect(res.body).toMatchObject({
      title: 'Model questions 2026', category: 'PRIMARY', subject: 'MATHEMATICS', type: 'MODEL_QUESTIONS', academicYear: 2026, status: 'DRAFT',
      edition: { id: edition, year: 2026, name: 'ROC 2026' },
      questionPaper: { name: 'Paper 1.pdf', size: PDF.length, mimeType: 'application/pdf', uploadedAt: expect.any(String) },
      markingGuide: { name: 'guide.png', mimeType: 'image/png' },
      createdBy: { id: ctx.ids.admin, name: 'admin Test' }, updatedBy: null, publishedAt: null, archivedAt: null, versions: [],
    });
    draft = res.body.id;
    const pub = await create('HEAD_COACH', { ...base, title: 'Past paper 2025 seniors', category: 'seniors', subject: 'PHYSICS', type: 'PAST_PAPER', academicYear: 2025, status: 'PUBLISHED' }).expect(201);
    expect(pub.body).toMatchObject({ category: 'SENIOR', status: 'PUBLISHED', markingGuide: null, edition: null, publishedAt: expect.any(String) });
    published = pub.body.id;
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_RESOURCE_CREATED' } })).toBe(2);
  });

  it('refuses a missing question paper, a wrong file type, a file over 25 MB and a year that is not the edition\'s', async () => {
    expect((await create('ADMIN', base, {}).expect(422)).body.code).toBe('QUESTION_PAPER_REQUIRED');
    expect((await create('ADMIN', base, { paper: [EXE, 'paper.pdf'] }).expect(415)).body.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const big = Buffer.concat([PDF, Buffer.alloc(25 * 1024 * 1024 + 1, 0x20)]);
    expect((await create('ADMIN', base, { paper: [big, 'big.pdf'] }).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');   // the upload pipeline's per-file cap (multer, 25 MB), as for every upload
    expect((await create('ADMIN', { ...base, editionId: edition, academicYear: 2025 }).expect(422)).body.code).toBe('YEAR_EDITION_MISMATCH');
    await create('ADMIN', { ...base, title: 'ab' }).expect(400);
    await create('ADMIN', { ...base, academicYear: new Date().getUTCFullYear() + 2 }).expect(422);
    await create('MENTOR', base).expect(403);
    expect(await p().competitionResource.count()).toBe(2);
  });

  it('viewers see published resources only, with filters; drafts are 404', async () => {
    for (const who of ['STUDENT', 'TEACHER', 'MENTOR']) {
      const list = (await http().get(V).set(bearer(t[who])).expect(200)).body;
      expect(list.data.map((r: any) => r.id)).toEqual([published]);
    }
    expect((await http().get(V).set(bearer(t.STUDENT)).query({ category: 'primary' }).expect(200)).body.data).toEqual([]);
    expect((await http().get(V).set(bearer(t.STUDENT)).query({ category: 'SENIOR', subject: 'PHYSICS', type: 'PAST_PAPER', academicYear: 2025, q: 'past' }).expect(200)).body.meta.total).toBe(1);
    expect((await http().get(V).set(bearer(t.STUDENT)).query({ editionId: edition }).expect(200)).body.meta.total).toBe(0);
    expect((await http().get(`${V}/filters`).set(bearer(t.STUDENT)).query({ category: 'seniors' }).expect(200)).body).toEqual({ years: [2025], subjects: ['PHYSICS'], types: ['PAST_PAPER'], languages: ['ENGLISH'] });
    expect((await http().get(`${V}/filters`).set(bearer(t.STUDENT)).query({ category: 'PRIMARY' }).expect(200)).body).toEqual({ years: [], subjects: [], types: [], languages: [] });
    const dl = await bin(http().get(`${V}/${published}/question-paper`).set(bearer(t.STUDENT))).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="paper\.pdf"/);
    expect((dl.body as Buffer).equals(PDF)).toBe(true);
    expect((await http().get(`${V}/${published}/marking-guide`).set(bearer(t.STUDENT)).expect(404)).body.code).toBe('FILE_NOT_FOUND');
    await http().get(`${V}/${draft}/question-paper`).set(bearer(t.STUDENT)).expect(404);
    await http().get(`${V}/${draft}/marking-guide`).set(bearer(t.TEACHER)).expect(404);
    await http().get(V).expect(401);
  });

  it('anyone, without signing in, sees published resources and downloads their question papers; no staff names; marking guides need a sign-in', async () => {
    const P = '/api/v1/competitions/public/resources';
    const list = (await http().get(P).expect(200)).body;
    expect(list.data.map((r: any) => r.id)).toEqual([published]);
    expect(Object.keys(list.data[0]).sort()).toEqual(['academicYear', 'category', 'description', 'edition', 'id', 'language', 'markingGuide', 'publishedAt', 'questionPaper', 'subject', 'title', 'type', 'updatedAt']);
    expect(JSON.stringify(list)).not.toMatch(/createdBy|updatedBy|admin Test|Cr HEAD_COACH/);
    expect(list.data[0]).toMatchObject({ category: 'SENIOR', subject: 'PHYSICS', questionPaper: { name: 'paper.pdf' }, markingGuide: null });
    expect((await http().get(P).query({ category: 'primary' }).expect(200)).body.data).toEqual([]);
    expect((await http().get(P).query({ category: 'SENIOR', subject: 'PHYSICS', type: 'PAST_PAPER', academicYear: 2025, q: 'past' }).expect(200)).body.meta.total).toBe(1);
    expect((await http().get(`${P}/filters`).query({ category: 'seniors' }).expect(200)).body).toEqual({ years: [2025], subjects: ['PHYSICS'], types: ['PAST_PAPER'], languages: ['ENGLISH'] });
    const dl = await bin(http().get(`${P}/${published}/question-paper`)).expect(200);
    expect((dl.body as Buffer).equals(PDF)).toBe(true);
    await http().get(`${P}/${draft}/question-paper`).expect(404);                     // a draft (with a marking guide) is never public
    await http().get(`${P}/${randomUUID()}/question-paper`).expect(404);
    await http().get(`${P}/${draft}/marking-guide`).expect(404);                      // no public route for marking guides
    await http().get(`${V}/${draft}/marking-guide`).expect(401);                      // the signed-in route still needs a sign-in
    expect((await http().get(P).set(bearer(t.STUDENT)).expect(200)).body.data.map((r: any) => r.id)).toEqual([published]);   // a token changes nothing
  });

  it('managers list every status with filters, preview any file, edit metadata (audited)', async () => {
    const all = (await http().get(M).set(bearer(t.ROF_STAFF)).expect(200)).body;
    expect(all.meta.total).toBe(2);
    expect((await http().get(M).set(bearer(t.ROF_STAFF)).query({ status: 'DRAFT' }).expect(200)).body.data.map((r: any) => r.id)).toEqual([draft]);
    expect((await http().get(M).set(bearer(t.ADMIN)).query({ editionId: edition }).expect(200)).body.data.map((r: any) => r.id)).toEqual([draft]);
    expect(((await bin(http().get(`${M}/${draft}/question-paper`).set(bearer(t.HEAD_COACH))).expect(200)).body as Buffer).equals(PDF)).toBe(true);
    expect(((await bin(http().get(`${M}/${draft}/marking-guide`).set(bearer(t.HEAD_COACH))).expect(200)).body as Buffer).equals(PNG)).toBe(true);
    const edited = (await http().patch(`${M}/${draft}`).set(bearer(t.HEAD_COACH)).send({ title: 'Model questions 2026 (revised)', editionId: null }).expect(200)).body;
    expect(edited).toMatchObject({ title: 'Model questions 2026 (revised)', edition: null, updatedBy: { name: 'Cr HEAD_COACH' } });
    expect((await http().patch(`${M}/${draft}`).set(bearer(t.ADMIN)).send({ editionId: edition, academicYear: 2024 }).expect(422)).body.code).toBe('YEAR_EDITION_MISMATCH');
    await http().patch(`${M}/${draft}`).set(bearer(t.ADMIN)).send({ editionId: edition }).expect(200);
    await http().patch(`${M}/${draft}`).set(bearer(t.ADMIN)).send({ status: 'PUBLISHED' }).expect(400);
    await http().get(`${M}/${randomUUID()}`).set(bearer(t.ADMIN)).expect(404);
    await http().get(M).set(bearer(t.STUDENT)).expect(403);
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_RESOURCE_UPDATED', entityId: draft } })).toBe(2);
  });

  it('replacing files and removing the marking guide keep the old files as versions; they survive the orphan cleanup', async () => {
    const before = await p().competitionResource.findUniqueOrThrow({ where: { id: draft } });
    const r1 = (await http().put(`${M}/${draft}/question-paper`).set(bearer(t.ADMIN)).attach('file', PNG, 'paper-v2.png').expect(200)).body;
    expect(r1.questionPaper).toMatchObject({ name: 'paper-v2.png', mimeType: 'image/png' });
    const r2 = (await http().put(`${M}/${draft}/marking-guide`).set(bearer(t.ADMIN)).attach('file', PDF, 'guide-v2.pdf').expect(200)).body;
    expect(r2.markingGuide).toMatchObject({ name: 'guide-v2.pdf' });
    const r3 = (await http().delete(`${M}/${draft}/marking-guide`).set(bearer(t.ADMIN)).expect(200)).body;
    expect(r3.markingGuide).toBeNull();
    expect((await http().delete(`${M}/${draft}/marking-guide`).set(bearer(t.ADMIN)).expect(404)).body.code).toBe('MARKING_GUIDE_NOT_FOUND');
    await http().put(`${M}/${draft}/question-paper`).set(bearer(t.ADMIN)).attach('file', EXE, 'x.pdf').expect(415);
    await http().put(`${M}/${draft}/question-paper`).set(bearer(t.ADMIN)).expect(422);

    const detail = (await http().get(`${M}/${draft}`).set(bearer(t.ADMIN)).expect(200)).body;
    expect(detail.versions.map((v: any) => [v.kind, v.file.name]).sort()).toEqual([
      ['MARKING_GUIDE', 'guide-v2.pdf'], ['MARKING_GUIDE', 'guide.png'], ['QUESTION_PAPER', 'Paper 1.pdf'],
    ]);
    const oldPaper = detail.versions.find((v: any) => v.kind === 'QUESTION_PAPER');
    expect(oldPaper.replacedBy).toEqual({ id: ctx.ids.admin, name: 'admin Test' });
    const versionIds = (await p().competitionResourceFileVersion.findMany({ where: { resourceId: draft } })).map((v) => v.fileId);
    expect(versionIds).toContain(before.questionPaperId);
    expect(versionIds).toContain(before.markingGuideId);

    // Every competition file older than a day, plus one unreferenced: only the unreferenced one is removed.
    const storage = ctx.app.get(StorageService);
    const orphan = await storage.store({ buffer: PDF, originalname: 'orphan.pdf' } as Express.Multer.File, 'COMPETITION_RESOURCE', null);
    await p().fileObject.updateMany({ where: { purpose: 'COMPETITION_RESOURCE' }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const kept = await p().fileObject.findMany({ where: { purpose: 'COMPETITION_RESOURCE', id: { not: orphan.id } }, select: { id: true } });
    expect(await storage.cleanupOrphans()).toBe(1);
    expect(await p().fileObject.findUnique({ where: { id: orphan.id } })).toBeNull();
    expect(await p().fileObject.count({ where: { id: { in: kept.map((k) => k.id) } } })).toBe(kept.length);
    // The stored bytes of an old version are still there: managers can download it.
    const old = await bin(http().get(`${M}/${draft}/versions/${oldPaper.id}/file`).set(bearer(t.ROF_STAFF))).expect(200);
    expect((old.body as Buffer).equals(PDF)).toBe(true);
    await http().get(`${M}/${draft}/versions/${randomUUID()}/file`).set(bearer(t.ADMIN)).expect(404);
    await http().get(`${M}/${draft}/versions/${oldPaper.id}/file`).set(bearer(t.STUDENT)).expect(403);
    // No viewer route serves versions.
    await http().get(`${V}/${draft}/versions/${oldPaper.id}/file`).set(bearer(t.STUDENT)).expect(404);
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_RESOURCE_FILE_REPLACED', entityId: draft } })).toBe(2);
    expect(await p().auditLog.count({ where: { action: 'COMPETITION_RESOURCE_MARKING_GUIDE_REMOVED', entityId: draft } })).toBe(1);
  });

  it('concurrent replacements never lose a file: every replaced paper stays in the history or is current', async () => {
    const id = (await create('ADMIN', { ...base, title: 'Concurrent replace' }).expect(201)).body.id;
    const results = await Promise.all([1, 2, 3, 4].map((n) => http().put(`${M}/${id}/question-paper`).set(bearer(t.ADMIN)).attach('file', PDF, `paper-c${n}.pdf`)));
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    for (const r of results.filter((x) => x.status !== 200)) expect(r.status).toBe(409);
    // Each successful replacement moved exactly one earlier file into the history; nothing was dropped.
    const versions = await p().competitionResourceFileVersion.count({ where: { resourceId: id, kind: 'QUESTION_PAPER' } });
    expect(versions).toBe(ok);
  });

  it('publish, unpublish, archive, restore: only from the right status; viewers follow; old versions never reach viewers', async () => {
    const act = (id: string, a: string, code = 200) => http().post(`${M}/${id}/${a}`).set(bearer(t.ADMIN)).expect(code);
    expect((await act(draft, 'unpublish', 409)).body.code).toBe('INVALID_STATE_TRANSITION');
    expect((await act(draft, 'restore', 409)).body.code).toBe('INVALID_STATE_TRANSITION');
    expect((await act(draft, 'publish')).body).toMatchObject({ status: 'PUBLISHED', publishedAt: expect.any(String) });
    await act(draft, 'publish', 409);
    const dl = await bin(http().get(`${V}/${draft}/question-paper`).set(bearer(t.STUDENT))).expect(200);
    expect((dl.body as Buffer).equals(PNG)).toBe(true);   // the CURRENT paper, never the old one
    await http().get(`${V}/${draft}/marking-guide`).set(bearer(t.STUDENT)).expect(404);   // removed: the old guides are versions only
    expect((await act(draft, 'unpublish')).body.status).toBe('DRAFT');
    await http().get(`${V}/${draft}/question-paper`).set(bearer(t.STUDENT)).expect(404);
    expect((await act(published, 'archive')).body).toMatchObject({ status: 'ARCHIVED', archivedAt: expect.any(String) });
    await http().get(`${V}/${published}/question-paper`).set(bearer(t.MENTOR)).expect(404);
    expect((await http().get(V).set(bearer(t.STUDENT)).expect(200)).body.data).toEqual([]);
    await act(published, 'archive', 409);
    expect((await act(published, 'restore')).body).toMatchObject({ status: 'DRAFT', archivedAt: null });
    await http().post(`${M}/${published}/publish`).set(bearer(t.TEACHER)).expect(403);
    for (const a of ['PUBLISHED', 'UNPUBLISHED', 'ARCHIVED', 'RESTORED']) {
      expect(await p().auditLog.count({ where: { action: `COMPETITION_RESOURCE_${a}` } }), a).toBeGreaterThan(0);
    }
  });
  it('language (owner 2026-12-09): English by default or Kinyarwanda; every list filters by it; the filter options list the languages', async () => {
    const fields = { ...base, category: 'SENIOR', academicYear: 2026, status: 'PUBLISHED' };
    const en = (await create('ADMIN', { ...fields, title: 'Language check English' }).expect(201)).body;
    const rw = (await create('ADMIN', { ...fields, title: 'Language check Kinyarwanda', language: 'KINYARWANDA' }).expect(201)).body;
    expect([en.language, rw.language]).toEqual(['ENGLISH', 'KINYARWANDA']);
    await create('ADMIN', { ...fields, title: 'Language check French', language: 'FRENCH' }).expect(400);

    const titles = async (url: string, query: Record<string, string | number>, token?: string) => {
      const r = http().get(url).query({ category: 'SENIOR', academicYear: 2026, q: 'Language check', ...query });
      if (token) r.set(bearer(token));
      return (await r.expect(200)).body.data.map((x: { title: string; language: string }) => `${x.title}|${x.language}`).sort();
    };
    const P = '/api/v1/competitions/public/resources';
    for (const [url, token] of [[P, undefined], [V, t.STUDENT], [M, t.ADMIN]] as const) {
      expect(await titles(url, { language: 'ENGLISH' }, token)).toEqual(['Language check English|ENGLISH']);
      expect(await titles(url, { language: 'KINYARWANDA' }, token)).toEqual(['Language check Kinyarwanda|KINYARWANDA']);
      expect(await titles(url, {}, token)).toEqual(['Language check English|ENGLISH', 'Language check Kinyarwanda|KINYARWANDA']);
    }
    await http().get(P).query({ language: 'FRENCH' }).expect(400);
    expect((await http().get(`${P}/filters`).query({ category: 'SENIOR' }).expect(200)).body.languages).toEqual(['ENGLISH', 'KINYARWANDA']);

    // Changed by a manager.
    const changed = (await http().patch(`${M}/${rw.id}`).set(bearer(t.ADMIN)).send({ language: 'ENGLISH' }).expect(200)).body;
    expect(changed.language).toBe('ENGLISH');
    expect(await titles(P, { language: 'KINYARWANDA' })).toEqual([]);
  });
});
