/**
 * The Gallery (owner 2027-01-02), end to end: Administrators add photos (title, year, place, caption), change and remove
 * them; everyone sees them on the public Gallery, by year (newest first), and opens each image without a sign-in.
 */
import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

describe('Gallery (e2e)', () => {
  let ctx: TestContext;
  let admin: string, coach: string, student: string;
  const http = () => ctx.http();
  const A = '/api/v1/admin/gallery';
  const P = '/api/v1/public/gallery';

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    coach = await login(ctx, 'mentor.j');
    student = await login(ctx, 'student.j');
  });
  afterAll(async () => { await ctx?.app.close(); });

  const add = (token: string, fields: Record<string, string>, file: Buffer = PNG, name = 'photo.png') => {
    let req = http().post(A).set(bearer(token));
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req.attach('file', file, name);
  };

  it('an Administrator adds photos; the public Gallery lists them by year, newest first, and serves each image without a sign-in', async () => {
    expect((await http().get(P).expect(200)).body).toEqual({ years: [], total: 0 });
    const a = (await add(admin, { title: 'December Camp 2026 Full Cohort', year: '2026', place: 'Kigali Campus', caption: 'Students and mentors on the lawn.' }).expect(201)).body;
    const b = (await add(admin, { title: 'Geometry Workshop', year: '2025', place: 'Kigali' }).expect(201)).body;
    const c = (await add(admin, { title: 'Scholars Portrait', year: '2026', sortOrder: '0' }).expect(201)).body;
    expect(a).toMatchObject({ title: 'December Camp 2026 Full Cohort', year: 2026, place: 'Kigali Campus', url: `${P}/${a.id}/photo` });
    const pub = (await http().get(P).expect(200)).body;
    expect(pub.total).toBe(3);
    expect(pub.years.map((y: { year: number }) => y.year)).toEqual([2026, 2025]);
    expect(pub.years[0].photos.map((p: { id: string }) => p.id).sort()).toEqual([a.id, c.id].sort());
    expect(pub.years[1].photos[0]).toEqual({ id: b.id, title: 'Geometry Workshop', year: 2025, place: 'Kigali', caption: null, url: `${P}/${b.id}/photo` });
    const img = await http().get(`${P}/${a.id}/photo`).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toBe('public, max-age=86400');
  });

  it('change the words, year and order; remove a photo (gone from the public Gallery and its image); audited', async () => {
    const list = (await http().get(A).set(bearer(admin)).expect(200)).body;
    const photo = list.years.flatMap((y: { photos: Array<{ id: string; title: string }> }) => y.photos).find((p: { title: string }) => p.title === 'Geometry Workshop');
    const changed = (await http().patch(`${A}/${photo.id}`).set(bearer(admin)).send({ title: 'Geometry Problem-Solving Workshop', year: 2024, caption: '  A coach at the whiteboard.  ', sortOrder: 2 }).expect(200)).body;
    expect(changed).toMatchObject({ title: 'Geometry Problem-Solving Workshop', year: 2024, caption: 'A coach at the whiteboard.', sortOrder: 2 });
    await http().delete(`${A}/${photo.id}`).set(bearer(admin)).expect(200);
    await http().get(`${P}/${photo.id}/photo`).expect(404);
    expect((await http().get(P).expect(200)).body.years.map((y: { year: number }) => y.year)).toEqual([2026]);
    for (const action of ['GALLERY_PHOTO_ADDED', 'GALLERY_PHOTO_UPDATED', 'GALLERY_PHOTO_REMOVED']) {
      expect(await ctx.prisma.auditLog.count({ where: { action } })).toBeGreaterThan(0);
    }
  });

  it('only images are accepted; a title and a year are required; only Administrators manage the Gallery', async () => {
    expect((await add(admin, { title: 'A document', year: '2026' }, PDF, 'paper.pdf')).status).toBe(415);
    expect((await add(admin, { year: '2026' })).status).toBe(400);
    expect((await add(admin, { title: 'No year' })).status).toBe(400);
    expect((await http().post(A).set(bearer(admin)).field('title', 'No file').field('year', '2026')).status).toBe(400);
    for (const token of [coach, student]) {
      expect((await http().get(A).set(bearer(token))).status).toBe(403);
      expect((await add(token, { title: 'Not mine', year: '2026' })).status).toBe(403);
    }
    expect((await http().get(A)).status).toBe(401);
  });
});
