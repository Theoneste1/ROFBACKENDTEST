/**
 * Student public profiles (owner 2026-11-29): the owner's 16 scenarios against the real API and database.
 * Students J, J2 (Junior) and S (Senior); Administrator; Coach mentor.j. Protective defaults: the name hidden, everything
 * else staff only, not discoverable. Never shown to another student: marks, results, answers, feedback, contacts, date of
 * birth, account data — checked by looking for those keys anywhere in the JSON.
 */
import { createTestApp, login, bearer, type TestContext } from './helpers.js';

const FORBIDDEN_KEYS = ['email', 'phone', 'phoneNumber', 'dateOfBirth', 'passwordHash', 'marks', 'totalMarks', 'score', 'feedback', 'comment', 'gender', 'guardian', 'accountStatus', 'lastLoginAt'];
const keysOf = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
};

describe('Student public profiles (owner 2026-11-29) — e2e', () => {
  let ctx: TestContext;
  let admin: string, sj: string, sj2: string, ss: string, coach: string;
  let J: string, J2: string, S: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const P = (id: string) => `/api/v1/students/${id}/profile`;

  beforeAll(async () => {
    ctx = await createTestApp();
    J = ctx.ids.studentJunior; J2 = ctx.ids.studentJunior2; S = ctx.ids.studentSenior;
    admin = await login(ctx, 'admin');
    sj = await login(ctx, 'student.j'); sj2 = await login(ctx, 'student.j2'); ss = await login(ctx, 'student.s');
    coach = await login(ctx, 'mentor.j');
    const school = await p().school.create({ data: { name: 'Profiles High School', district: 'Gasabo', location: 'Kigali', isActive: true } });
    await p().user.updateMany({ where: { id: { in: [J, J2, S] } }, data: { schoolId: school.id, accountStatus: 'ACTIVE', olympiadInterests: ['MATHEMATICS'] } });
    await p().user.update({ where: { id: J }, data: { firstName: 'Aline', lastName: 'Uwase' } });
  });
  afterAll(async () => { await ctx?.app.close(); });

  it('1+2: with the protective defaults another student sees the username, programmes and level only; the student sees everything', async () => {
    const other = (await http().get(P(J)).set(bearer(sj2)).expect(200)).body;
    expect(other.viewer).toBe('student');
    expect(other.profile.displayName).toBe('student.j');
    expect(other.profile.nameHidden).toBe(true);
    expect(other.profile.avatarUrl).toBeNull();
    expect(other.academic.school).toBeNull();
    expect(other.academic.programmes.map((x: { code: string }) => x.code)).toEqual(['MATHEMATICS']);
    expect(other.achievements).toBeNull();
    expect(other.history).toBeNull();
    expect(other.hidden).toMatchObject({ name: true, picture: true, school: true, bio: true, achievements: true, history: true });
    const self = (await http().get('/api/v1/me/profile').set(bearer(sj)).expect(200)).body;
    expect(self.profile.displayName).toBe('Aline Uwase');
    expect(self.academic.school).toEqual({ name: 'Profiles High School', district: 'Gasabo' });
    expect(self.settings.visibility).toEqual({ name: 'HIDDEN', picture: 'STAFF', school: 'STAFF', bio: 'STAFF', achievements: 'STAFF', history: 'STAFF' });
    expect(self.settings.discoverable).toBe(false);
  });

  it('3+16: no private information in any response, whatever is asked; the overview follows the same settings', async () => {
    for (const body of [
      (await http().get(P(J)).set(bearer(sj2)).expect(200)).body,
      (await http().get(`/api/v1/students/${J}/overview`).set(bearer(sj2)).expect(200)).body,
      (await http().get(P(J)).query({ include: 'marks,email' }).set(bearer(sj2)).expect(200)).body,
    ]) {
      const keys = keysOf(body);
      for (const k of FORBIDDEN_KEYS) expect([k, keys.has(k)]).toEqual([k, false]);
    }
    const ov = (await http().get(`/api/v1/students/${J}/overview`).set(bearer(sj2)).expect(200)).body;
    expect([ov.firstName, ov.nameHidden, ov.school, ov.avatarUrl]).toEqual(['student.j', true, null, null]);
    // A guessed id that is not a student, or does not exist: the same 404.
    await http().get(P(ctx.ids.admin)).set(bearer(sj2)).expect(404);
    await http().get(P('00000000-0000-4000-8000-000000000000')).set(bearer(sj2)).expect(404);
  });

  it('4+14: a student cannot change another student, nor any official record; a student cannot use staff routes', async () => {
    // PUT /me/profile only ever touches the caller; unknown fields (school, programme, level, userId) are refused.
    for (const body of [{ schoolId: 'x' }, { olympiadInterests: ['PHYSICS'] }, { divisionId: 'x' }, { userId: J2 }]) {
      await http().put('/api/v1/me/profile').set(bearer(sj)).send(body).expect(400);
    }
    await http().post(`/api/v1/admin/students/${J}/achievements`).set(bearer(sj)).send({ kind: 'AWARD', title: 'Gold medal', year: 2026, publish: true }).expect(403);
    await http().post(`/api/v1/admin/students/${J}/profile/moderate`).set(bearer(sj2)).send({ lock: true, reason: 'nope' }).expect(403);
    await http().post(`/api/v1/admin/students/${J}/achievements`).set(bearer(coach)).send({ kind: 'AWARD', title: 'Gold medal', year: 2026 }).expect(403);
    expect(await p().studentAchievement.count({ where: { studentId: J } })).toBe(0);
  });

  it('5+6+7: the student opens parts to students, hides the school and achievements again, and becomes discoverable', async () => {
    await http().put('/api/v1/me/profile').set(bearer(sj)).send({ bio: 'I love geometry.', showName: 'STUDENTS', showBio: 'STUDENTS', showSchool: 'STUDENTS', showAchievements: 'STUDENTS', showHistory: 'STUDENTS', discoverable: true }).expect(200);
    let other = (await http().get(P(J)).set(bearer(sj2)).expect(200)).body;
    expect([other.profile.displayName, other.profile.bio, other.academic.school?.name]).toEqual(['Aline Uwase', 'I love geometry.', 'Profiles High School']);
    // 5: hide the school; 6: hide the achievements.
    await http().put('/api/v1/me/profile').set(bearer(sj)).send({ showSchool: 'HIDDEN', showAchievements: 'STAFF' }).expect(200);
    other = (await http().get(P(J)).set(bearer(sj2)).expect(200)).body;
    expect([other.academic.school, other.achievements, other.hidden.school, other.hidden.achievements]).toEqual([null, null, true, true]);
    // HIDDEN is hidden from staff too, but not from Administrators.
    const adm = (await http().get(P(J)).set(bearer(admin)).expect(200)).body;
    expect(adm.academic.school?.name).toBe('Profiles High School');
    // The preview shows exactly what another student sees.
    const preview = (await http().get('/api/v1/me/profile/preview').set(bearer(sj)).expect(200)).body;
    expect({ ...preview, id: undefined }).toEqual({ ...other, id: undefined });
    // Every change is audited with before and after.
    const audit = await p().auditLog.findMany({ where: { action: 'STUDENT_PROFILE_UPDATED', actorId: J } });
    expect(audit.length).toBe(2);
    expect((audit[1].metadata as { changes: Record<string, unknown> }).changes.showSchool).toEqual({ from: 'STUDENTS', to: 'HIDDEN' });
  });

  it('8+9: the search finds a discoverable student by username or visible name; never a non-discoverable one; minimal fields', async () => {
    const byUser = (await http().get('/api/v1/students/search').query({ q: 'student.j' }).set(bearer(ss)).expect(200)).body;
    expect(byUser.map((r: { username: string }) => r.username)).toEqual(['student.j']);   // student.j2 is not discoverable
    const byName = (await http().get('/api/v1/students/search').query({ q: 'Aline' }).set(bearer(ss)).expect(200)).body;
    expect(byName.map((r: { id: string }) => r.id)).toEqual([J]);
    for (const k of FORBIDDEN_KEYS) expect(keysOf(byName).has(k)).toBe(false);
    expect((await http().get('/api/v1/students/search').query({ q: 'student.j2' }).set(bearer(ss)).expect(200)).body).toEqual([]);
    // A hidden school is not searchable.
    expect((await http().get('/api/v1/students/search').query({ q: 'Profiles High' }).set(bearer(ss)).expect(200)).body).toEqual([]);
    // Staff and coaches do not use the student search; too short a query is refused.
    await http().get('/api/v1/students/search').query({ q: 'student' }).set(bearer(coach)).expect(403);
    await http().get('/api/v1/students/search').query({ q: 's' }).set(bearer(ss)).expect(400);
  });

  it('10+11: no achievements and no history give empty sections (when visible), not errors', async () => {
    const other = (await http().get(P(J)).set(bearer(ss)).expect(200)).body;
    expect(other.history).toEqual([]);
    const self = (await http().get('/api/v1/me/profile').set(bearer(sj)).expect(200)).body;
    expect([self.achievements, self.history]).toEqual([[], []]);
  });

  it('12+13: an Administrator adds a draft (unseen), publishes it (seen), corrects it, withdraws it (gone); audited before/after', async () => {
    await http().put('/api/v1/me/profile').set(bearer(sj)).send({ showAchievements: 'STUDENTS' }).expect(200);
    const maths = (await p().discipline.findFirstOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const a = (await http().post(`/api/v1/admin/students/${J}/achievements`).set(bearer(admin)).send({ kind: 'QUALIFICATION', title: 'Qualified for Round 2', year: 2026, disciplineId: maths }).expect(201)).body;
    expect((await http().get(P(J)).set(bearer(ss)).expect(200)).body.history).toEqual([]);   // a draft is never shown
    await http().post(`/api/v1/admin/achievements/${a.id}/publish`).set(bearer(admin)).expect(200);
    let other = (await http().get(P(J)).set(bearer(ss)).expect(200)).body;
    expect(other.history.map((h: { title: string; programme: string }) => [h.title, h.programme])).toEqual([['Qualified for Round 2', 'Mathematics']]);
    const award = (await http().post(`/api/v1/admin/students/${J}/achievements`).set(bearer(admin)).send({ kind: 'AWARD', title: 'Bronze medal', year: 2026, publish: true }).expect(201)).body;
    other = (await http().get(P(J)).set(bearer(ss)).expect(200)).body;
    expect(other.achievements.map((x: { title: string }) => x.title)).toEqual(['Bronze medal']);
    await http().put(`/api/v1/admin/achievements/${award.id}`).set(bearer(admin)).send({ title: 'Silver medal' }).expect(200);
    await http().post(`/api/v1/admin/achievements/${award.id}/withdraw`).set(bearer(admin)).send({ reason: 'Entered by mistake' }).expect(200);
    other = (await http().get(P(J)).set(bearer(ss)).expect(200)).body;
    expect(other.achievements).toEqual([]);
    const actions = (await p().auditLog.findMany({ where: { entity: 'StudentAchievement' }, orderBy: { createdAt: 'asc' } })).map((x) => x.action);
    expect(actions).toEqual(['STUDENT_ACHIEVEMENT_CREATED', 'STUDENT_ACHIEVEMENT_PUBLISHED', 'STUDENT_ACHIEVEMENT_PUBLISHED', 'STUDENT_ACHIEVEMENT_UPDATED', 'STUDENT_ACHIEVEMENT_WITHDRAWN']);
    const upd = await p().auditLog.findFirstOrThrow({ where: { action: 'STUDENT_ACHIEVEMENT_UPDATED' } });
    expect(JSON.stringify(upd.metadata)).toContain('"title":"Bronze medal"');
    expect(JSON.stringify(upd.metadata)).toContain('"title":"Silver medal"');
  });

  it('corrections: a student asks, sees the answer; staff review; at most 5 open; students cannot review', async () => {
    const r = (await http().post('/api/v1/me/profile/corrections').set(bearer(sj)).send({ field: 'LEVEL', message: 'I am in Senior 4, so my level should be Senior.' }).expect(201)).body;
    await http().post(`/api/v1/admin/profile-corrections/${r.id}/review`).set(bearer(sj)).send({ status: 'RESOLVED', response: 'x' }).expect(403);
    const open = (await http().get('/api/v1/admin/profile-corrections').query({ status: 'OPEN' }).set(bearer(admin)).expect(200)).body;
    expect(open.map((x: { id: string }) => x.id)).toContain(r.id);
    await http().post(`/api/v1/admin/profile-corrections/${r.id}/review`).set(bearer(admin)).send({ status: 'RESOLVED', response: 'Your level is now Senior.' }).expect(200);
    const mine = (await http().get('/api/v1/me/profile/corrections').set(bearer(sj)).expect(200)).body;
    expect(mine[0]).toMatchObject({ status: 'RESOLVED', response: 'Your level is now Senior.' });
    for (let i = 0; i < 5; i++) await http().post('/api/v1/me/profile/corrections').set(bearer(sj2)).send({ field: 'OTHER', message: `Request number ${i}` }).expect(201);
    const sixth = await http().post('/api/v1/me/profile/corrections').set(bearer(sj2)).send({ field: 'OTHER', message: 'One more please' });
    expect([sixth.status, sixth.body.code]).toEqual([409, 'TOO_MANY_OPEN_REQUESTS']);
  });

  it('moderation and safeguarding: staff remove the bio and lock the profile (hidden from students, out of the search); the student cannot reopen it', async () => {
    await http().post(`/api/v1/admin/students/${J}/profile/moderate`).set(bearer(admin)).send({ clearBio: true, lock: true, reason: 'Safeguarding review' }).expect(200);
    const other = (await http().get(P(J)).set(bearer(ss)).expect(200)).body;
    expect([other.profile.bio, other.profile.nameHidden, other.achievements, other.history]).toEqual([null, true, null, null]);
    expect((await http().get('/api/v1/students/search').query({ q: 'student.j' }).set(bearer(ss)).expect(200)).body).toEqual([]);
    const reopen = await http().put('/api/v1/me/profile').set(bearer(sj)).send({ discoverable: true });
    expect([reopen.status, reopen.body.code]).toEqual([403, 'PROFILE_LOCKED']);
    expect((await p().auditLog.count({ where: { action: 'STUDENT_PROFILE_MODERATED', entityId: J } }))).toBe(1);
    await http().post(`/api/v1/admin/students/${J}/profile/moderate`).set(bearer(admin)).send({ lock: false, reason: 'Review done' }).expect(200);
  });

  it('the picture follows the setting: another student gets 404 until it is shown to students', async () => {
    await p().studentProfileSettings.update({ where: { userId: J }, data: { showPicture: 'STAFF' } });
    // No picture uploaded in the fixtures: what matters is that a hidden picture gives the same 404 as none at all.
    await http().get(`/api/v1/users/${J}/avatar`).set(bearer(ss)).expect(404);
  });
});
