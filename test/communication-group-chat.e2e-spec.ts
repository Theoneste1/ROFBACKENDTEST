/**
 * Group chat (owner 2026-12-19), end to end, in a Communication Group:
 *  - reactions: one of each kind per member, counted with "mine"; never on a removed message; members only;
 *  - @tags: a tagged member is told once (in-app), also when an edit tags someone new; @all only by the group's
 *    administrators and moderators (refused for members), and it tells every other member; e-mail addresses tag nobody;
 *  - topics marked as questions and the "questions" filter; a deleted message stays as a placeholder;
 *  - choice questions: only moderators and administrators add one; 2 to 10 options; members answer (one, or several
 *    when allowed), change and take back their answer; counts and "mine"; the wording changes only while nobody has
 *    answered; closing (by hand or at the closing time) stops answers; who chose what for the asker and moderators only;
 *  - a member's card: every member sees the username, picture, roles and counts; moderators, administrators and LMS
 *    managers also the full name, school and grade; a non-member of the group is a 404.
 */
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

describe('Group chat: reactions, @tags, questions, choice questions, member card (e2e)', () => {
  let ctx: TestContext;
  let admin: string, coach: string, sj: string, sj2: string, ss: string;
  let groupId = '';
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const G = '/api/v1/communication-groups';
  const A = '/api/v1/admin/communication-groups';
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };
  const post = (token: string, body: Record<string, unknown>) => http().post(`${G}/${groupId}/messages`).set(bearer(token)).send(body);

  beforeAll(async () => {
    ctx = await createTestApp();
    [admin, coach, sj, sj2, ss] = await Promise.all(['admin', 'mentor.j', 'student.j', 'student.j2', 'student.s'].map((u) => login(ctx, u)));
    // mentor.j is the group's moderator; student.j and student.j2 members; student.s outside the group.
    const g = (await http().post(A).set(bearer(admin)).send({ name: 'Chat camp', memberIds: [ctx.ids.studentJunior, ctx.ids.studentJunior2, ctx.ids.mentorJunior] }).expect(201)).body;
    groupId = g.id;
    await http().patch(`${G}/${groupId}/members/${ctx.ids.mentorJunior}`).set(bearer(admin)).send({ role: 'MODERATOR' }).expect(200);
  }, 180_000);
  afterAll(async () => { await ctx?.app.close(); });

  it('reactions: one of each kind per member, counted with "mine"; members only; never on a deleted message', async () => {
    const m = (await post(sj, { body: 'Who else is going to the camp?' }).expect(201)).body;
    expect(m).toMatchObject({ reactions: [], isQuestion: false, mentions: [], mentionsAll: false, poll: null, can: { react: true } });
    const R = `${G}/${groupId}/messages/${m.id}/reactions`;
    expect((await http().put(`${R}/LIKE`).set(bearer(sj2)).expect(200)).body.reactions).toEqual([{ type: 'LIKE', count: 1, mine: true }]);
    await http().put(`${R}/LIKE`).set(bearer(sj2)).expect(200);   // twice: still one
    await http().put(`${R}/CELEBRATE`).set(bearer(coach)).expect(200);
    const seen = (await http().put(`${R}/LIKE`).set(bearer(coach)).expect(200)).body.reactions;
    expect(seen).toEqual([{ type: 'LIKE', count: 2, mine: true }, { type: 'CELEBRATE', count: 1, mine: true }]);
    expect((await http().delete(`${R}/LIKE`).set(bearer(coach)).expect(200)).body.reactions).toEqual([{ type: 'LIKE', count: 1, mine: false }, { type: 'CELEBRATE', count: 1, mine: true }]);
    expect((await http().put(`${R}/ANGRY`).set(bearer(sj2))).status).toBe(400);
    expect((await http().put(`${R}/LIKE`).set(bearer(ss))).status).toBe(404);
    // The list shows the counts to each reader.
    const listed = (await http().get(`${G}/${groupId}/messages`).set(bearer(sj)).expect(200)).body.data.find((x: any) => x.id === m.id);
    expect(listed.reactions).toEqual([{ type: 'LIKE', count: 1, mine: false }, { type: 'CELEBRATE', count: 1, mine: false }]);
    // Deleted: a placeholder without text or reactions, and no new reactions.
    await http().delete(`${G}/${groupId}/messages/${m.id}`).set(bearer(sj)).expect(200);
    expect(await code(http().put(`${R}/LIKE`).set(bearer(sj2)))).toEqual([409, 'MESSAGE_REMOVED']);
    const gone = (await http().get(`${G}/${groupId}/messages`).set(bearer(sj2)).expect(200)).body.data.find((x: any) => x.id === m.id);
    expect(gone).toMatchObject({ deleted: true, body: null, reactions: [], author: { username: 'student.j' } });
  });

  it('@tags: the tagged member is told once; a new tag in an edit tells only the new person; e-mail addresses tag nobody', async () => {
    const m = (await post(sj, { body: 'Hi @student.j2 and @Mentor.J, write to someone@example.org. @nobody.here' }).expect(201)).body;
    expect(m.mentions.map((x: any) => x.username).sort()).toEqual(['mentor.j', 'student.j2']);
    const told = (userId: string) => p().notification.count({ where: { type: 'communicationGroup.mention', userId, data: { path: ['messageId'], equals: m.id } } });
    expect(await told(ctx.ids.studentJunior2)).toBe(1);
    expect(await told(ctx.ids.mentorJunior)).toBe(1);
    expect(await told(ctx.ids.admin)).toBe(0);
    const edited = (await http().patch(`${G}/${groupId}/messages/${m.id}`).set(bearer(sj)).send({ body: 'Hi @student.j2, @mentor.j and @admin' }).expect(200)).body;
    expect(edited.mentions.map((x: any) => x.username).sort()).toEqual(['admin', 'mentor.j', 'student.j2']);
    expect(await told(ctx.ids.studentJunior2)).toBe(1);
    expect(await told(ctx.ids.admin)).toBe(1);
    const n = await p().notification.findFirstOrThrow({ where: { type: 'communicationGroup.mention', userId: ctx.ids.admin } });
    expect(n.title).toBe('@student.j tagged you in Chat camp');
  });

  it('@all: refused for members; a moderator tags everyone, and every other member is told', async () => {
    expect(await code(post(sj, { body: 'Hello @all' }))).toEqual([403, 'MENTION_ALL_FORBIDDEN']);
    const m = (await post(coach, { body: 'Reminder for @all: bring your calculator.' }).expect(201)).body;
    expect(m.mentionsAll).toBe(true);
    const told = await p().notification.findMany({ where: { type: 'communicationGroup.mention', data: { path: ['messageId'], equals: m.id } }, select: { userId: true, title: true } });
    expect(told.map((t) => t.userId).sort()).toEqual([ctx.ids.admin, ctx.ids.studentJunior, ctx.ids.studentJunior2].sort());
    expect(told[0].title).toBe('@mentor.j tagged everyone in Chat camp');
  });

  it('questions: a topic marked as a question, the "questions" filter; never a reply or an announcement', async () => {
    const q = (await post(sj2, { body: 'Do the sessions overlap with the lab?', isQuestion: true }).expect(201)).body;
    expect(q.isQuestion).toBe(true);
    const listed = (await http().get(`${G}/${groupId}/messages`).query({ view: 'questions' }).set(bearer(sj)).expect(200)).body.data;
    expect(listed.map((x: any) => x.id)).toEqual([q.id]);
    expect(await code(post(sj, { body: 'A reply', parentId: q.id, isQuestion: true }))).toEqual([400, 'INVALID_MESSAGE']);
    expect(await code(post(admin, { body: 'Both?', isQuestion: true, isAnnouncement: true }))).toEqual([400, 'INVALID_MESSAGE']);
  });

  describe('choice questions', () => {
    let messageId = '';
    const V = () => `${G}/${groupId}/messages/${messageId}/poll`;
    const poll = { question: 'Which camp are you attending?', options: ['Mathematics Camp', 'Computing Camp', 'Physics Camp'] };

    it('only the group\'s moderators and administrators add one; 2 to 10 distinct options; never in a reply', async () => {
      expect(await code(post(sj, { body: 'Vote!', poll }))).toEqual([403, 'GROUP_FORBIDDEN']);
      expect(await code(post(coach, { body: 'Vote!', poll: { ...poll, options: ['Only one'] } }))).toEqual([400, 'VALIDATION_FAILED']);
      expect(await code(post(coach, { body: 'Vote!', poll: { ...poll, options: ['A', 'a'] } }))).toEqual([400, 'INVALID_POLL']);
      expect(await code(post(coach, { body: 'Vote!', poll: { ...poll, closesAt: '2020-01-01T00:00:00Z' } }))).toEqual([400, 'INVALID_POLL']);
      const m = (await post(coach, { body: 'Please choose your camp by tonight.', poll }).expect(201)).body;
      messageId = m.id;
      expect(m.poll).toMatchObject({ question: poll.question, allowMultiple: false, open: true, voterCount: 0, can: { vote: true, edit: true, editOptions: true, close: true, seeVoters: true } });
      expect(m.poll.options.map((o: any) => [o.label, o.count, o.mine])).toEqual([['Mathematics Camp', 0, false], ['Computing Camp', 0, false], ['Physics Camp', 0, false]]);
      expect(await code(post(coach, { body: 'Reply', parentId: m.id, poll }))).toEqual([400, 'INVALID_MESSAGE']);
    });

    it('the wording changes while nobody has answered', async () => {
      const m = (await http().patch(V()).set(bearer(coach)).send({ options: ['Mathematics Camp', 'Computing Camp'] }).expect(200)).body;
      expect(m.poll.options.map((o: any) => o.label)).toEqual(['Mathematics Camp', 'Computing Camp']);
      expect((await http().patch(V()).set(bearer(sj)).send({ question: 'Mine now' })).status).toBe(403);
    });

    it('members answer one option, change it and take it back; counts and "mine"; one answer only unless several are allowed', async () => {
      const { options } = (await http().get(`${G}/${groupId}/messages`).set(bearer(sj)).expect(200)).body.data.find((x: any) => x.id === messageId).poll;
      const [maths, computing] = options.map((o: any) => o.id);
      expect(await code(http().put(`${V()}/vote`).set(bearer(sj)).send({ optionIds: [maths, computing] }))).toEqual([400, 'ONE_OPTION_ONLY']);
      expect(await code(http().put(`${V()}/vote`).set(bearer(sj)).send({ optionIds: ['00000000-0000-4000-8000-000000000000'] }))).toEqual([400, 'INVALID_OPTION']);
      let m = (await http().put(`${V()}/vote`).set(bearer(sj)).send({ optionIds: [maths] }).expect(200)).body;
      expect(m.poll.options.map((o: any) => [o.count, o.mine])).toEqual([[1, true], [0, false]]);
      m = (await http().put(`${V()}/vote`).set(bearer(sj)).send({ optionIds: [computing] }).expect(200)).body;
      expect(m.poll.options.map((o: any) => [o.count, o.mine])).toEqual([[0, false], [1, true]]);
      await http().put(`${V()}/vote`).set(bearer(sj2)).send({ optionIds: [computing] }).expect(200);
      m = (await http().delete(`${V()}/vote`).set(bearer(sj)).expect(200)).body;
      expect(m.poll).toMatchObject({ voterCount: 1 });
      await http().put(`${V()}/vote`).set(bearer(sj)).send({ optionIds: [maths] }).expect(200);
      expect((await http().put(`${V()}/vote`).set(bearer(ss)).send({ optionIds: [maths] })).status).toBe(404);
      // Answered: the wording is fixed; "several answers" may still be allowed.
      expect(await code(http().patch(V()).set(bearer(coach)).send({ question: 'Changed?' }))).toEqual([409, 'POLL_ANSWERED']);
      const several = (await http().patch(V()).set(bearer(coach)).send({ allowMultiple: true }).expect(200)).body;
      expect(several.poll).toMatchObject({ allowMultiple: true, can: { editOptions: false } });
      await http().put(`${V()}/vote`).set(bearer(sj)).send({ optionIds: [maths, computing] }).expect(200);
      expect(await code(http().patch(V()).set(bearer(coach)).send({ allowMultiple: false }))).toEqual([409, 'POLL_ANSWERED']);
    });

    it('who chose what: the asker and the moderators only', async () => {
      expect(await code(http().get(`${V()}/voters`).set(bearer(sj)))).toEqual([403, 'GROUP_FORBIDDEN']);
      const v = (await http().get(`${V()}/voters`).set(bearer(coach)).expect(200)).body;
      expect(v.voterCount).toBe(2);
      expect(v.options.map((o: any) => [o.label, o.voters.map((x: any) => x.username).sort()])).toEqual([
        ['Mathematics Camp', ['student.j']], ['Computing Camp', ['student.j', 'student.j2']],
      ]);
    });

    it('closing stops answers; the results stay; a past closing time closes it too', async () => {
      const closed = (await http().post(`${V()}/close`).set(bearer(coach)).expect(200)).body;
      expect(closed.poll).toMatchObject({ open: false, voterCount: 2, can: { vote: false, close: false } });
      const { options } = closed.poll;
      expect(await code(http().put(`${V()}/vote`).set(bearer(sj2)).send({ optionIds: [options[0].id] }))).toEqual([409, 'POLL_CLOSED']);
      expect(await code(http().delete(`${V()}/vote`).set(bearer(sj)))).toEqual([409, 'POLL_CLOSED']);
      // A closing time that passes closes it without anyone pressing a button.
      const timed = (await post(admin, { body: 'Quick one', poll: { question: 'Saturday?', options: ['Yes', 'No'], closesAt: new Date(Date.now() + 60_000).toISOString() } }).expect(201)).body;
      await p().communicationGroupPoll.update({ where: { messageId: timed.id }, data: { closesAt: new Date(Date.now() - 1000) } });
      expect(await code(http().put(`${G}/${groupId}/messages/${timed.id}/poll/vote`).set(bearer(sj)).send({ optionIds: [timed.poll.options[0].id] }))).toEqual([409, 'POLL_CLOSED']);
    });
  });

  it('a member\'s card: roles and counts for everyone; full name, school and grade for moderators, administrators and managers', async () => {
    const C = `${G}/${groupId}/members/${ctx.ids.studentJunior}/card`;
    const forMember = (await http().get(C).set(bearer(sj2)).expect(200)).body;
    expect(forMember).toMatchObject({ username: 'student.j', role: 'STUDENT', groupRole: 'MEMBER', details: null, accountLink: null });
    expect(forMember.messageCount).toBeGreaterThan(0);
    const forModerator = (await http().get(C).set(bearer(coach)).expect(200)).body;
    expect(forModerator.details).toMatchObject({ fullName: expect.any(String), gradeLevel: expect.any(String) });
    expect(forModerator.accountLink).toBeNull();
    const forManager = (await http().get(C).set(bearer(admin)).expect(200)).body;
    expect(forManager.accountLink).toBe(`/admin/users/${ctx.ids.studentJunior}`);
    expect((await http().get(`${G}/${groupId}/members/${ctx.ids.studentSenior}/card`).set(bearer(sj2))).status).toBe(404);
    expect((await http().get(C).set(bearer(ss))).status).toBe(404);
  });
});
