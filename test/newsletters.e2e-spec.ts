/**
 * Newsletters (owner 2026-12-10), end to end: the Super Administrator (only) starts the 2026 year-end letter from its
 * template, previews it ([placeholders] highlighted, photos named for the page to fill in), uploads a photo and uses
 * it, saves (a save over a newer version is refused), and deletes a draft. Administrators and everyone else: 403.
 */
import { createTestApp, login, bearer, type TestContext } from './helpers.js';

/** A 1×1 JPEG. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

describe('Newsletters (e2e)', () => {
  let ctx: TestContext;
  let superAdmin: string, admin: string, coach: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const N = '/api/v1/admin/newsletters';

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    await p().user.create({ data: { username: 'nl.super_admin', firstName: 'Super', lastName: 'Nl', email: 'nl.super_admin@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    superAdmin = await login(ctx, 'nl.super_admin');
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  let id: string;
  let draft: { updatedAt: string; content: { sections: Array<Record<string, any>> } & Record<string, any> };

  it('only the Super Administrator may open newsletters', async () => {
    await http().get(N).expect(401);
    await http().get(N).set(bearer(admin)).expect(403);
    await http().get(N).set(bearer(coach)).expect(403);
    await http().post(N).set(bearer(admin)).send({ title: 'x', template: 'blank' }).expect(403);
    await http().get(N).set(bearer(superAdmin)).expect(200);
  });

  it('starts the 2026 year-end letter from its template and lists it', async () => {
    await http().post(N).set(bearer(superAdmin)).send({ title: 'x', template: 'nope' }).expect(400);
    const created = (await http().post(N).set(bearer(superAdmin)).send({ title: 'Year in review 2026', template: 'year-2026' }).expect(201)).body;
    id = created.id;
    draft = created;
    expect(created.status).toBe('DRAFT');
    expect(created.content.subject).toBe('ROF 2026: Year in Review');
    expect(created.content.sections.map((s: { type: string }) => s.type)).toContain('people');
    const list = (await http().get(N).set(bearer(superAdmin)).expect(200)).body;
    expect(list).toEqual([expect.objectContaining({ id, title: 'Year in review 2026', subject: 'ROF 2026: Year in Review', status: 'DRAFT' })]);
    expect(await p().auditLog.count({ where: { action: 'NEWSLETTER_CREATED', entityId: id } })).toBe(1);
  });

  it('previews the unsaved sections: placeholders highlighted, photos named for the page', async () => {
    const res = (await http().post(`${N}/${id}/preview`).set(bearer(superAdmin)).send({ content: draft.content }).expect(200)).body;
    expect(res.html).toContain('Pan-African Informatics Olympiad');
    expect(res.html).toContain('<span class="nl-fill"');
    expect(res.html).toContain('rof-image:builtin:pamo-stage');
    expect(res.html).toContain('rof-image:logo');
    expect(res.text).toContain('Invitation Selection Tests');
    const bad = await http().post(`${N}/${id}/preview`).set(bearer(superAdmin)).send({ content: { ...draft.content, sections: [{ id: 'a', type: 'html' }] } });
    expect([bad.status, bad.body.code]).toEqual([400, 'NEWSLETTER_INVALID']);
  });

  it('uploads a photo, uses it for an alumnus, and saves', async () => {
    await http().post(`${N}/${id}/images`).set(bearer(admin)).attach('file', JPEG, 'edmond.jpg').expect(403);
    const notImage = await http().post(`${N}/${id}/images`).set(bearer(superAdmin)).attach('file', Buffer.from('%PDF-1.4 x'), 'x.pdf');
    expect(notImage.status).toBeGreaterThanOrEqual(400);
    const img = (await http().post(`${N}/${id}/images`).set(bearer(superAdmin)).attach('file', JPEG, 'edmond.jpg').expect(201)).body;
    const got = await http().get(`${N}/${id}/images/${img.id}`).set(bearer(superAdmin)).expect(200);
    expect(got.headers['content-type']).toContain('image/jpeg');

    const content = structuredClone(draft.content);
    const alumni = content.sections.find((s) => s.type === 'people')!;
    alumni.items[0].name = 'Edmond Tester';
    alumni.items[0].image = { kind: 'file', id: img.id };
    const saved = (await http().put(`${N}/${id}`).set(bearer(superAdmin)).send({ title: 'Year in review 2026 (v2)', content, expectedUpdatedAt: draft.updatedAt }).expect(200)).body;
    expect(saved.title).toBe('Year in review 2026 (v2)');
    expect(saved.content.sections.find((s: { type: string }) => s.type === 'people').items[0]).toMatchObject({ name: 'Edmond Tester', image: { kind: 'file', id: img.id } });
    expect(saved.images).toEqual([expect.objectContaining({ id: img.id, name: 'edmond.jpg' })]);

    // The same draft saved from an older copy (another tab) is refused.
    const stale = await http().put(`${N}/${id}`).set(bearer(superAdmin)).send({ content, expectedUpdatedAt: draft.updatedAt });
    expect([stale.status, stale.body.code]).toEqual([409, 'NEWSLETTER_CHANGED']);

    const preview = (await http().post(`${N}/${id}/preview`).set(bearer(superAdmin)).send({ content }).expect(200)).body;
    expect(preview.html).toContain(`rof-image:file:${img.id}`);
    expect(await p().auditLog.count({ where: { action: 'NEWSLETTER_UPDATED', entityId: id } })).toBe(1);
  });

  it('refuses a photo of another newsletter', async () => {
    const other = (await http().post(N).set(bearer(superAdmin)).send({ title: 'Other', template: 'blank' }).expect(201)).body;
    const img = (await http().post(`${N}/${other.id}/images`).set(bearer(superAdmin)).attach('file', JPEG, 'o.jpg').expect(201)).body;
    const content = structuredClone(draft.content);
    content.sections[0].image = { kind: 'file', id: img.id };
    const res = await http().put(`${N}/${id}`).set(bearer(superAdmin)).send({ content });
    expect([res.status, res.body.code]).toEqual([400, 'NEWSLETTER_INVALID']);
    await http().get(`${N}/${id}/images/${img.id}`).set(bearer(superAdmin)).expect(404);

    await http().delete(`${N}/${other.id}`).set(bearer(admin)).expect(403);
    await http().delete(`${N}/${other.id}`).set(bearer(superAdmin)).expect(200);
    await http().get(`${N}/${other.id}`).set(bearer(superAdmin)).expect(404);
    expect(await p().newsletterImage.count({ where: { fileId: img.id } })).toBe(0);
    expect(await p().auditLog.count({ where: { action: 'NEWSLETTER_DELETED', entityId: other.id } })).toBe(1);
  });
});
