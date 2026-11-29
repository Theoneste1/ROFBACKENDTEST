/**
 * Archive a test (owner 2026-11-29): hidden from every list and closed to new answers, restorable; only an empty test;
 * Administrators any test; Head Coaches and Coaches only the tests of their own subjects; a reason; audited.
 *
 * Fixtures: Mathematics (Head Coach HM heads it; Coach X is a member) and a new Physics subject (Coach Z is authorised to
 * mark it). Students J and J2.
 */
import { randomUUID } from 'node:crypto';

import { createTestApp, login, bearer, PDF, type TestContext } from './helpers.js';

const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe('Archive a test (owner 2026-11-29) — e2e', () => {
  let ctx: TestContext;
  let admin: string, hm: string, cx: string, cz: string, sj: string;
  let maths: string, physics: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const T = '/api/v1/admin/tests';
  const MK = '/api/v1/marking/tests';
  const ME = '/api/v1/me/tests';
  const newTest = async (title: string, subjectId: string, publish = true) => {
    const res = await http().post(T).set(bearer(admin)).send({
      title, subjectId, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: 20,
      questions: [{ prompt: 'Question 1', maxMarks: 20 }],
    }).expect(201);
    const id = res.body.id as string;
    if (publish) {
      await http().put(`${T}/${id}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
      await http().post(`${T}/${id}/publish`).set(bearer(admin)).expect(200);
    }
    return id;
  };
  const adminList = async (archived = false) =>
    ((await http().get(T).query({ limit: 100, ...(archived && { archived: 'true' }) }).set(bearer(admin)).expect(200)).body.data as Array<{ id: string }>).map((t) => t.id);
  const studentList = async () => ((await http().get(ME).query({ limit: 100 }).set(bearer(sj)).expect(200)).body.data as Array<{ id: string }>).map((t) => t.id);

  beforeAll(async () => {
    process.env.HEAD_COACHES_ENABLED = 'true';
    process.env.QUESTION_MARKING_ENABLED = 'true';
    ctx = await createTestApp();
    maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    physics = (await p().discipline.create({ data: { code: 'PHYSICS_ARCH', name: 'Physics', sortOrder: 1 } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    const mk = async (username: string, role: 'HEAD_COACH' | 'MENTOR') =>
      (await p().user.create({ data: { username, firstName: username, lastName: 'Test', email: `${username}@test.local`, role, passwordHash: hash, activatedAt: new Date() } })).id;
    const hmId = await mk('arch.head', 'HEAD_COACH');
    const xId = await mk('arch.x', 'MENTOR');
    const zId = await mk('arch.z', 'MENTOR');
    await p().programmeMembership.create({ data: { userId: hmId, disciplineId: maths, source: 'MANUAL' } });
    await p().programmeMembership.create({ data: { userId: xId, disciplineId: maths, source: 'MANUAL' } });
    admin = await login(ctx, 'admin');
    await http().post('/api/v1/admin/test-markers').set(bearer(admin)).send({ coachId: zId, subjectId: physics }).expect(201);
    hm = await login(ctx, 'arch.head'); cx = await login(ctx, 'arch.x'); cz = await login(ctx, 'arch.z');
    sj = await login(ctx, 'student.j');
  });
  afterAll(async () => {
    delete process.env.HEAD_COACHES_ENABLED; delete process.env.QUESTION_MARKING_ENABLED;
    await ctx?.app.close();
  });

  it('an Administrator archives an empty published test: hidden from lists, closed to answers, audited; restore brings it back', async () => {
    const id = await newTest('Mathematics duplicate (admin)', maths);
    expect(await studentList()).toContain(id);
    expect(await status(http().post(`${T}/${id}/archive`).set(bearer(admin)).send({}))).toEqual([400, 'VALIDATION_FAILED']);
    const a = (await http().post(`${T}/${id}/archive`).set(bearer(admin)).send({ reason: 'Duplicate of the real test' }).expect(200)).body;
    expect(a.archived).toBe(true);
    expect(await adminList()).not.toContain(id);
    expect(await adminList(true)).toContain(id);
    expect(await studentList()).not.toContain(id);
    expect((await http().post(`${ME}/${id}/submission`).set(bearer(sj)).send({ clientKey: randomUUID(), typedAnswer: 'x' })).status).toBe(404);
    expect(await status(http().post(`${T}/${id}/archive`).set(bearer(admin)).send({ reason: 'again' }))).toEqual([409, 'TEST_ALREADY_ARCHIVED']);
    const log = await p().auditLog.findFirstOrThrow({ where: { action: 'TEST_ARCHIVED', entityId: id } });
    expect((log.metadata as { reason: string }).reason).toBe('Duplicate of the real test');
    await http().post(`${T}/${id}/restore`).set(bearer(admin)).send({}).expect(200);
    expect(await adminList()).toContain(id);
    expect(await studentList()).toContain(id);
    expect(await p().auditLog.count({ where: { action: 'TEST_RESTORED', entityId: id } })).toBe(1);
    expect(await status(http().post(`${T}/${id}/restore`).set(bearer(admin)).send({}))).toEqual([409, 'TEST_NOT_ARCHIVED']);
  });

  it('a test with a submitted answer cannot be archived (move its answers first)', async () => {
    const id = await newTest('Mathematics with an answer', maths);
    await http().post(`${ME}/${id}/submission`).set(bearer(sj)).send({ clientKey: randomUUID(), typedAnswer: 'My answer' }).expect(201);
    const r = await http().post(`${T}/${id}/archive`).set(bearer(admin)).send({ reason: 'Duplicate' });
    expect([r.status, r.body.code]).toEqual([409, 'TEST_HAS_ANSWERS']);
    expect(r.body.message).toMatch(/1 submitted answer\. Move it to the right test first/);
  });

  it('Head Coaches: only the tests of the subjects they head (draft tests too)', async () => {
    const own = await newTest('Mathematics draft (head coach)', maths, false);
    const other = await newTest('Physics (head coach cannot)', physics);
    await http().post(`${T}/${own}/archive`).set(bearer(hm)).send({ reason: 'Duplicate draft' }).expect(200);
    expect(await status(http().post(`${T}/${other}/archive`).set(bearer(hm)).send({ reason: 'Not mine' }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    await http().post(`${T}/${own}/restore`).set(bearer(hm)).send({}).expect(200);
  });

  it('Coaches: list, archive and restore the tests of their own subjects only (programmes or marker authorisations)', async () => {
    const m = await newTest('Mathematics duplicate (coach)', maths);
    const ph = await newTest('Physics duplicate (coach)', physics);
    const listX = (await http().get(MK).query({ limit: 100 }).set(bearer(cx)).expect(200)).body.data as Array<{ id: string; canArchive: boolean }>;
    expect(listX.map((t) => t.id)).toContain(m);
    expect(listX.map((t) => t.id)).not.toContain(ph);
    expect(listX.find((t) => t.id === m)?.canArchive).toBe(true);
    await http().post(`${MK}/${m}/archive`).set(bearer(cx)).send({ reason: 'Duplicate test' }).expect(200);
    expect(await status(http().post(`${MK}/${ph}/archive`).set(bearer(cx)).send({ reason: 'Not my subject' }))).toEqual([403, 'SCOPE_FORBIDDEN']);
    const archivedX = (await http().get(MK).query({ archived: 'true' }).set(bearer(cx)).expect(200)).body.data as Array<{ id: string }>;
    expect(archivedX.map((t) => t.id)).toContain(m);
    // Coach Z is authorised to mark Physics (no programme): Physics is theirs.
    await http().post(`${MK}/${ph}/archive`).set(bearer(cz)).send({ reason: 'Duplicate physics test' }).expect(200);
    await http().post(`${MK}/${ph}/restore`).set(bearer(cz)).send({}).expect(200);
    await http().post(`${MK}/${m}/restore`).set(bearer(cx)).send({}).expect(200);
    // Students and Teachers never reach the coach routes; Administrators use their own.
    expect((await http().get(MK).set(bearer(sj))).status).toBe(403);
  });

  it('an archived test is never a destination of a paper move', async () => {
    const src = await newTest('Mathematics source (move)', maths);
    const dest = await newTest('Mathematics destination (archived)', maths);
    await http().post(`${ME}/${src}/submission`).set(bearer(sj)).send({ clientKey: randomUUID(), typedAnswer: 'Answer' }).expect(201);
    const sub = await p().testSubmission.findFirstOrThrow({ where: { testId: src } });
    await http().post(`${T}/${dest}/archive`).set(bearer(admin)).send({ reason: 'Duplicate' }).expect(200);
    const r = (await http().post('/api/v1/admin/test-submissions/reassign').set(bearer(admin))
      .send({ submissionIds: [sub.id], testId: dest, reason: 'Moving to the archived test', dryRun: true }).expect(200)).body;
    expect(r.ready).toBe(0);
    expect(r.skipped[0].code).toBe('TEST_NOT_PUBLISHED');
  });
});
