/**
 * Archived accounts and results (owner 2026-12-23): "when I archive the user, it should not appear anywhere, unless I
 * go to check in the archived users" — and "no ranking": the ranks are not worked out again. An archived student's
 * result is hidden from the staff results list, the ranking, the report and the marks report; every other student
 * keeps their rank. Restoring the account brings the result back.
 */
import { createTestApp, login, bearer, type TestContext } from './helpers.js';

describe('Archived accounts are hidden from results; ranks stay (e2e)', () => {
  let ctx: TestContext;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const T = '/api/v1/admin/tests';
  const R = (id: string) => `${T}/${id}/results`;
  let admin = '', testId = '';
  const S = ['ar-s-1', 'ar-s-2', 'ar-s-3'] as const;   // totals 15, 10, 5 → ranks 1, 2, 3

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await login(ctx, 'admin');
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const school = (await p().school.findFirstOrThrow({ where: { name: 'Test School' } })).id;
    const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
    const created = await http().post(T).set(bearer(admin)).send({
      title: 'Archived results round', subjectId: maths, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120),
      maxMarks: 20, questions: [{ prompt: 'Q one', maxMarks: 20 }],
    }).expect(201);
    testId = created.body.id;
    await http().post(`${T}/${testId}/publish`).set(bearer(admin)).expect(200);
    const [q1] = (await p().testQuestion.findMany({ where: { testId } })).map((q) => q.id);
    const coach = ctx.ids.mentorJunior;
    for (const [i, id] of S.entries()) {
      const total = 15 - i * 5;
      await p().user.create({ data: {
        id, username: id.replace(/-/g, '.'), firstName: `Arch${i + 1}`, lastName: 'Student', email: `${id}@test.local`, passwordHash: 'x',
        role: 'STUDENT', gradeLevel: 'S5', divisionId: ctx.ids.junior, schoolId: school, activatedAt: new Date(), isApproved: true,
      } });
      await p().$executeRawUnsafe(`
        INSERT INTO "TestSubmission" ("id", "testId", "studentId", "publicCode", "status", "versionCount", "createdAt", "updatedAt")
        VALUES ('${id}-sub', '${testId}', '${id}', 'AR${i}-${id.slice(-1)}X', 'APPROVED', 1, now(), now())`);
      await p().$executeRawUnsafe(`
        INSERT INTO "TestSubmissionVersion" ("id", "submissionId", "number", "clientKey", "submittedById", "submitterRole", "submittedAt", "applicableDeadline", "underExtension", "typedAnswer", "pageCount")
        VALUES ('${id}-v', '${id}-sub', 1, 'k-${id}', '${id}', 'STUDENT', now(), now(), false, 'x', 0)`);
      await p().$executeRawUnsafe(`
        INSERT INTO "TestMarkerAssignment" ("id", "submissionId", "kind", "coachId", "assignedAt", "method")
        VALUES ('${id}-a', '${id}-sub', 'FIRST', '${coach}', now(), 'DISTRIBUTION')`);
      await p().$executeRawUnsafe(`
        INSERT INTO "TestMarking" ("id", "submissionId", "kind", "assignmentId", "markerId", "versionId", "status", "totalMarks", "submittedAt", "approvedAt", "createdAt", "updatedAt")
        VALUES ('${id}-m', '${id}-sub', 'FIRST', '${id}-a', '${coach}', '${id}-v', 'DRAFT', NULL, NULL, NULL, now(), now())`);
      await p().$executeRawUnsafe(`INSERT INTO "TestMarkingScore" ("id", "markingId", "questionId", "marks", "updatedAt") VALUES (gen_random_uuid()::text, '${id}-m', '${q1}', ${total}, now())`);
      await p().$executeRawUnsafe(`UPDATE "TestMarking" SET "totalMarks" = ${total}, "status" = 'APPROVED', "submittedAt" = now(), "approvedAt" = now() WHERE "id" = '${id}-m'`);
      await p().$executeRawUnsafe(`UPDATE "TestSubmission" SET "currentVersionId" = '${id}-v', "finalMarkingId" = '${id}-m' WHERE "id" = '${id}-sub'`);
    }
  });
  afterAll(async () => { await ctx?.app.close(); });

  const ranking = async () => (await http().get(`${R(testId)}/rankings`).set(bearer(admin)).expect(200)).body;
  const list = async () => (await http().get(R(testId)).set(bearer(admin)).expect(200)).body;
  const report = async () => (await http().get(`${R(testId)}/report`).set(bearer(admin)).expect(200)).body;

  it('everyone at first: ranks 1, 2, 3', async () => {
    const r = await ranking();
    expect(r.data.map((x: any) => [x.student.id, x.rank])).toEqual([['ar-s-1', 1], ['ar-s-2', 2], ['ar-s-3', 3]]);
    expect(r.meta.total).toBe(3);
    expect(list().then((l) => l.meta.total)).resolves.toBe(3);
  });

  it('an archived student is hidden; the others keep their ranks ("no ranking"); restoring brings them back', async () => {
    await p().user.update({ where: { id: 'ar-s-2' }, data: { accountStatus: 'ARCHIVED' } });
    try {
      const r = await ranking();
      expect(r.data.map((x: any) => [x.student.id, x.rank])).toEqual([['ar-s-1', 1], ['ar-s-3', 3]]);   // rank 3 stays 3
      expect(r.meta.total).toBe(2);
      const l = await list();
      expect(l.data.map((x: any) => x.student.id).sort()).toEqual(['ar-s-1', 'ar-s-3']);
      expect(l.meta.total).toBe(2);
      expect(JSON.stringify(await report())).not.toContain('ar-s-2');
      const csv = (await http().get(`${R(testId)}/export.csv`).set(bearer(admin)).expect(200)).text;
      expect(csv).not.toContain('Arch2');
      expect(csv).toContain('Arch1');
    } finally {
      await p().user.update({ where: { id: 'ar-s-2' }, data: { accountStatus: 'ACTIVE' } });
    }
    const r = await ranking();
    expect(r.data.map((x: any) => [x.student.id, x.rank])).toEqual([['ar-s-1', 1], ['ar-s-2', 2], ['ar-s-3', 3]]);
  });
});
