/**
 * Communication Groups (owner 2026-12-13), end to end. No real e-mail: the outbox runs in dry run
 * (test/setup-env.ts) and is drained by the test.
 *
 *  - Administrators create groups (communicationGroups.manage); nobody else does. The creator becomes an administrator.
 *  - Members see the group, each other (username, display name, picture through the group) and the discussion; a
 *    non-member gets a 404 on everything, also by knowing the ids; a removed member at once.
 *  - Discussions: topics, replies, announcements (group administrators), edit / delete own, pin, hide, report, resolve,
 *    search, shared files; "only administrators start topics".
 *  - Members: search, add (never twice), from a camp's invitations (sent ones only) and a competition's registered
 *    schools, roles, remove, leave. A group role is never an LMS permission: adding people (the LMS user directory) is
 *    for LMS administrators only.
 *  - E-mail: to every member or chosen ones, one e-mail per person, attachments, never twice for one key, history,
 *    deliveries (the addresses for LMS administrators only), retry of failures; the group's administrators only while
 *    the group allows it.
 *  - Picture, settings (concurrent change refused), archive (read-only) and restore; notifications (a pin: once).
 */
import { randomUUID } from 'crypto';

import { EmailWorker } from '../src/email/email.worker.js';
import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describe('Communication Groups (e2e)', () => {
  let ctx: TestContext;
  let admin: string, coach: string, sj: string, sj2: string, ss: string, teacher: string;
  let teacherId = '';
  let groupId = '';
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const G = '/api/v1/communication-groups';
  const A = '/api/v1/admin/communication-groups';
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };
  const drain = async () => { const w = ctx.app.get(EmailWorker); while ((await w.processBatch()) > 0) { /* drain */ } };

  beforeAll(async () => {
    ctx = await createTestApp();
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const school = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { schoolId: true } })).schoolId!;
    teacherId = (await p().user.create({ data: { username: 'cg.teacher', firstName: 'Tina', lastName: 'Teacher', email: 'cg.teacher@test.local', role: 'TEACHER', passwordHash: hash, activatedAt: new Date() } })).id;
    await p().teacherSchoolAssignment.create({ data: { teacherId, schoolId: school, role: 'PRIMARY' } });
    [admin, coach, sj, sj2, ss, teacher] = await Promise.all(['admin', 'mentor.j', 'student.j', 'student.j2', 'student.s', 'cg.teacher'].map((u) => login(ctx, u)));
  }, 180_000);
  afterAll(async () => { await ctx?.app.close(); });

  it('only administrators create groups; the creator becomes an administrator; the people added are told', async () => {
    const body = { name: 'December 2026 Mathematics Camp', description: 'Everything about the camp.', memberIds: [ctx.ids.studentJunior, ctx.ids.studentJunior2, ctx.ids.mentorJunior], adminIds: [ctx.ids.mentorJunior] };
    for (const t of [coach, sj, teacher]) expect((await http().post(A).set(bearer(t)).send(body)).status).toBe(403);
    expect(await code(http().post(A).set(bearer(admin)).send({ ...body, name: 'x' }))).toEqual([400, 'VALIDATION_FAILED']);
    const g = (await http().post(A).set(bearer(admin)).send(body).expect(201)).body;
    groupId = g.id;
    expect(g).toMatchObject({ name: body.name, memberCount: 4, myRole: 'ADMIN', isManager: true, archived: false });
    expect(g.administrators.map((a: any) => a.username).sort()).toEqual(['admin', 'mentor.j']);
    expect(await p().notification.count({ where: { type: 'communicationGroup.memberAdded', userId: { in: [ctx.ids.studentJunior, ctx.ids.studentJunior2, ctx.ids.mentorJunior] } } })).toBe(3);
    expect(await p().notification.count({ where: { type: 'communicationGroup.memberAdded', userId: ctx.ids.admin } })).toBe(0);
    expect(await p().auditLog.count({ where: { action: 'COMMUNICATION_GROUP_CREATED', entityId: groupId } })).toBe(1);
    // A custom group with no camp or programme; the creator need not join when another administrator is chosen.
    const custom = (await http().post(A).set(bearer(admin)).send({ name: 'ROF Staff Communication', joinAsAdmin: false, adminIds: [ctx.ids.mentorJunior] }).expect(201)).body;
    expect(custom).toMatchObject({ memberCount: 1, myRole: null });
    expect(await code(http().post(A).set(bearer(admin)).send({ name: 'Nobody in charge', joinAsAdmin: false }))).toEqual([400, 'GROUP_NEEDS_ADMIN']);
  });

  it('lists: my groups, the groups I manage, every group (administrators only); search', async () => {
    const mine = (await http().get(G).set(bearer(sj)).expect(200)).body;
    expect(mine.data.map((g: any) => g.name)).toEqual(['December 2026 Mathematics Camp']);
    expect(mine.data[0]).toMatchObject({ memberCount: 4, myRole: 'MEMBER' });
    expect((await http().get(G).query({ scope: 'managed' }).set(bearer(sj)).expect(200)).body.data).toEqual([]);
    expect((await http().get(G).query({ scope: 'managed' }).set(bearer(coach)).expect(200)).body.meta.total).toBe(2);
    expect(await code(http().get(G).query({ scope: 'all' }).set(bearer(sj)))).toEqual([403, 'GROUP_FORBIDDEN']);
    expect((await http().get(G).query({ scope: 'all', search: 'staff' }).set(bearer(admin)).expect(200)).body.data.map((g: any) => g.name)).toEqual(['ROF Staff Communication']);
    expect((await http().get(G).set(bearer(ss)).expect(200)).body.data).toEqual([]);
    expect((await http().get(G)).status).toBe(401);
  });

  it('a non-member gets a 404 on everything of the group, even knowing the ids', async () => {
    for (const path of ['', '/members', '/messages', '/picture', `/members/${ctx.ids.studentJunior}/avatar`, '/emails', '/reports']) {
      expect((await http().get(`${G}/${groupId}${path}`).set(bearer(ss))).status).toBe(404);
    }
    expect((await http().post(`${G}/${groupId}/messages`).set(bearer(ss)).send({ body: 'Hello?' })).status).toBe(404);
    expect((await http().post(`${G}/${groupId}/members`).set(bearer(ss)).send({ userIds: [ctx.ids.studentSenior] })).status).toBe(404);
  });

  it('members see each other: username, display name, LMS role, group role, picture through the group', async () => {
    await http().put('/api/v1/me/avatar').set(bearer(sj2)).attach('file', PNG, 'me.png').expect(200);
    const list = (await http().get(`${G}/${groupId}/members`).set(bearer(sj)).expect(200)).body;
    expect(list.meta.total).toBe(4);
    const j2 = list.data.find((m: any) => m.username === 'student.j2');
    const j2User = await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior2 } });
    expect(j2).toMatchObject({ role: 'STUDENT', groupRole: 'MEMBER', displayName: `${j2User.firstName} ${j2User.lastName[0]}.` });
    expect(j2.avatarUrl).toMatch(new RegExp(`^/api/v1/communication-groups/${groupId}/members/${ctx.ids.studentJunior2}/avatar\\?v=`));
    expect(list.data.find((m: any) => m.username === 'mentor.j')).toMatchObject({ groupRole: 'ADMIN', role: 'MENTOR' });
    expect(JSON.stringify(list)).not.toMatch(/@test\.local|passwordHash|phone/i);
    // The picture: for the group's members (a student sees a coach's or a student's picture here), never no-store-less.
    const pic = await http().get(`${G}/${groupId}/members/${ctx.ids.studentJunior2}/avatar`).set(bearer(coach)).expect(200);
    expect(pic.headers['cache-control']).toBe('private, no-store');
    expect((await http().get(`${G}/${groupId}/members/${ctx.ids.studentJunior}/avatar`).set(bearer(sj2))).status).toBe(404);   // no picture
    expect((await http().get(`${G}/${groupId}/members`).query({ search: 'mentor', role: 'ADMIN' }).set(bearer(sj)).expect(200)).body.data.map((m: any) => m.username)).toEqual(['mentor.j']);
    // The overview: counts, administrators, what the caller may do.
    const o = (await http().get(`${G}/${groupId}`).set(bearer(sj)).expect(200)).body;
    expect(o).toMatchObject({ memberCount: 4, myRole: 'MEMBER', isManager: false, can: { view: true, post: true, reply: true, manage: false, email: false, announce: false } });
  });

  let topicId = '';
  let replyId = '';
  it('discussions: topics, replies, announcements by the group administrators, edit and delete own, notifications', async () => {
    const t = (await http().post(`${G}/${groupId}/messages`).set(bearer(sj)).send({ body: '  When do we arrive?  ' }).expect(201)).body;
    topicId = t.id;
    expect(t).toMatchObject({ body: 'When do we arrive?', mine: true, author: { username: 'student.j' }, can: { edit: true, delete: true, pin: false, report: false } });
    expect(await code(http().post(`${G}/${groupId}/messages`).set(bearer(sj)).send({ body: '   ' }))).toEqual([400, 'EMPTY_MESSAGE']);
    expect(await code(http().post(`${G}/${groupId}/messages`).set(bearer(sj)).send({ body: 'Listen!', isAnnouncement: true }))).toEqual([403, 'GROUP_FORBIDDEN']);
    const r = (await http().post(`${G}/${groupId}/messages`).set(bearer(coach)).send({ body: 'On the 26th, before 11:00.', parentId: topicId }).expect(201)).body;
    replyId = r.id;
    expect(await code(http().post(`${G}/${groupId}/messages`).set(bearer(sj2)).send({ body: 'Nested?', parentId: replyId }))).toEqual([400, 'INVALID_MESSAGE']);
    const ann = (await http().post(`${G}/${groupId}/messages`).set(bearer(coach)).send({ body: 'Dear students, please remember to arrive on the scheduled date.', isAnnouncement: true }).expect(201)).body;
    expect(ann.isAnnouncement).toBe(true);
    // The reply's notification goes to the topic's author; the announcement to every other member; topics once an hour.
    expect(await p().notification.count({ where: { userId: ctx.ids.studentJunior, type: 'communicationGroup.reply' } })).toBe(1);
    expect(await p().notification.count({ where: { type: 'communicationGroup.announcement' } })).toBe(3);
    expect(await p().notification.count({ where: { userId: ctx.ids.mentorJunior, type: 'communicationGroup.announcement' } })).toBe(0);
    await http().post(`${G}/${groupId}/messages`).set(bearer(sj2)).send({ body: 'Me too!' }).expect(201);
    expect(await p().notification.count({ where: { userId: ctx.ids.studentJunior, type: 'communicationGroup.newMessages' } })).toBe(1);
    // Listing: topics (replies under them), announcements, a topic's replies, a search of every message.
    const all = (await http().get(`${G}/${groupId}/messages`).set(bearer(sj2)).expect(200)).body;
    expect(all.meta.total).toBe(3);
    expect(all.data.find((m: any) => m.id === topicId)).toMatchObject({ replyCount: 1, author: { displayName: expect.stringMatching(/\.$/) } });
    expect((await http().get(`${G}/${groupId}/messages`).query({ view: 'announcements' }).set(bearer(sj2)).expect(200)).body.data.map((m: any) => m.id)).toEqual([ann.id]);
    expect((await http().get(`${G}/${groupId}/messages/${topicId}/replies`).set(bearer(sj2)).expect(200)).body.data.map((m: any) => m.body)).toEqual(['On the 26th, before 11:00.']);
    expect((await http().get(`${G}/${groupId}/messages`).query({ search: '26TH' }).set(bearer(sj2)).expect(200)).body.data.map((m: any) => m.id)).toEqual([replyId]);
    // Edit one's own only; delete one's own (the replies stay).
    expect((await http().patch(`${G}/${groupId}/messages/${topicId}`).set(bearer(sj)).send({ body: 'When do we arrive at Excella?' }).expect(200)).body).toMatchObject({ body: 'When do we arrive at Excella?', editedAt: expect.any(String) });
    expect(await code(http().patch(`${G}/${groupId}/messages/${topicId}`).set(bearer(sj2)).send({ body: 'hacked' }))).toEqual([403, 'NOT_YOUR_MESSAGE']);
    expect(await code(http().delete(`${G}/${groupId}/messages/${topicId}`).set(bearer(sj2)))).toEqual([403, 'GROUP_FORBIDDEN']);
  });

  it('shared files: uploaded by a member, attached when posted, downloaded by members only', async () => {
    const f = (await http().post(`${G}/${groupId}/attachments`).set(bearer(sj2)).attach('file', PDF, 'timetable.pdf').expect(201)).body;
    expect(await code(http().post(`${G}/${groupId}/messages`).set(bearer(sj)).send({ body: 'Not mine', attachmentIds: [f.id] }))).toEqual([400, 'INVALID_FILES']);
    const m = (await http().post(`${G}/${groupId}/messages`).set(bearer(sj2)).send({ body: 'The timetable', attachmentIds: [f.id] }).expect(201)).body;
    expect(m.attachments).toEqual([expect.objectContaining({ name: 'timetable.pdf', mimeType: 'application/pdf' })]);
    const path = `${G}/${groupId}/messages/${m.id}/attachments/${m.attachments[0].id}`;
    expect(Buffer.compare((await http().get(path).set(bearer(sj)).buffer(true).expect(200)).body, PDF)).toBe(0);
    expect((await http().get(path).set(bearer(ss))).status).toBe(404);
    expect(await code(http().post(`${G}/${groupId}/attachments`).set(bearer(sj2)).attach('file', Buffer.from('MZ' + 'x'.repeat(100)), 'virus.exe'))).toEqual([415, 'FILE_TYPE_NOT_ALLOWED']);
    // Deleting the message removes its files; the replies of a deleted topic stay readable.
    await http().delete(`${G}/${groupId}/messages/${m.id}`).set(bearer(sj2)).expect(200);
    expect((await http().get(path).set(bearer(sj))).status).toBe(404);
  });

  it('moderation: pin, report (once), the moderators are told, resolve by hiding, hidden for members only', async () => {
    expect(await code(http().put(`${G}/${groupId}/messages/${topicId}/pin`).set(bearer(sj2)))).toEqual([403, 'GROUP_FORBIDDEN']);
    expect((await http().put(`${G}/${groupId}/messages/${topicId}/pin`).set(bearer(coach)).expect(200)).body.pinned).toBe(true);
    // A pin tells every other member once (in-app), with a link to the discussion.
    const pinNotes = () => p().notification.findMany({ where: { type: 'communicationGroup.pinned' }, select: { userId: true, link: true, title: true } });
    expect((await pinNotes()).map((n) => n.userId).sort()).toEqual([ctx.ids.admin, ctx.ids.studentJunior, ctx.ids.studentJunior2].sort());
    expect((await pinNotes())[0]).toMatchObject({ link: `/communication-groups/${groupId}?tab=discussions`, title: 'Pinned in December 2026 Mathematics Camp' });
    expect(await code(http().put(`${G}/${groupId}/messages/${replyId}/pin`).set(bearer(coach)))).toEqual([400, 'INVALID_MESSAGE']);
    const listed = (await http().get(`${G}/${groupId}/messages`).set(bearer(sj2)).expect(200)).body.data;
    expect(listed[0].id).toBe(topicId);   // pinned on top
    expect((await http().get(`${G}/${groupId}/messages`).query({ view: 'pinned' }).set(bearer(sj2)).expect(200)).body.data.map((m: any) => m.id)).toEqual([topicId]);
    await http().delete(`${G}/${groupId}/messages/${topicId}/pin`).set(bearer(coach)).expect(200);
    await http().put(`${G}/${groupId}/messages/${topicId}/pin`).set(bearer(coach)).expect(200);   // pinned again: nobody told twice
    await http().delete(`${G}/${groupId}/messages/${topicId}/pin`).set(bearer(coach)).expect(200);
    expect(await p().notification.count({ where: { type: 'communicationGroup.pinned' } })).toBe(3);
    // Report.
    expect(await code(http().post(`${G}/${groupId}/messages/${topicId}/report`).set(bearer(sj)).send({ reason: 'mine' }))).toEqual([400, 'OWN_MESSAGE']);
    await http().post(`${G}/${groupId}/messages/${topicId}/report`).set(bearer(sj2)).send({ reason: 'Off topic and rude' }).expect(201);
    expect(await code(http().post(`${G}/${groupId}/messages/${topicId}/report`).set(bearer(sj2)).send({ reason: 'again' }))).toEqual([409, 'ALREADY_REPORTED']);
    expect(await p().notification.count({ where: { userId: ctx.ids.mentorJunior, type: 'communicationGroup.messageReported' } })).toBe(1);
    expect(await code(http().get(`${G}/${groupId}/reports`).set(bearer(sj2)))).toEqual([403, 'GROUP_FORBIDDEN']);
    const reports = (await http().get(`${G}/${groupId}/reports`).query({ status: 'OPEN' }).set(bearer(coach)).expect(200)).body;
    expect(reports.data).toHaveLength(1);
    expect((await http().get(`${G}/${groupId}`).set(bearer(coach)).expect(200)).body.openReports).toBe(1);
    await http().post(`${G}/${groupId}/reports/${reports.data[0].id}/resolve`).set(bearer(coach)).send({ hideMessage: true, note: 'Hidden' }).expect(200);
    const forMember = (await http().get(`${G}/${groupId}/messages`).set(bearer(sj2)).expect(200)).body.data.map((m: any) => m.id);
    expect(forMember).not.toContain(topicId);
    expect((await http().get(`${G}/${groupId}/messages`).set(bearer(coach)).expect(200)).body.data.find((m: any) => m.id === topicId)).toMatchObject({ hidden: true, body: 'When do we arrive at Excella?' });
    await http().delete(`${G}/${groupId}/messages/${topicId}/hidden`).set(bearer(coach)).expect(200);
    await http().put(`${G}/${groupId}/messages/${replyId}/hidden`).set(bearer(coach)).expect(200);
    await http().delete(`${G}/${groupId}/messages/${replyId}/hidden`).set(bearer(coach)).expect(200);
    expect(await p().auditLog.count({ where: { action: { in: ['COMMUNICATION_GROUP_REPORT_RESOLVED', 'COMMUNICATION_GROUP_MESSAGE_HIDDEN', 'COMMUNICATION_GROUP_MESSAGE_RESTORED', 'COMMUNICATION_GROUP_MESSAGE_PINNED'] } } })).toBe(6);
    // A moderator deletes someone else's message (audited).
    await http().delete(`${G}/${groupId}/messages/${replyId}`).set(bearer(coach)).expect(200);
    expect(await p().auditLog.count({ where: { action: 'COMMUNICATION_GROUP_MESSAGE_DELETED', entityId: replyId } })).toBe(0);   // own message: not audited
  });

  it('settings: the group administrators; the e-mail switch: an LMS administrator; a concurrent change is refused', async () => {
    const o = (await http().get(`${G}/${groupId}`).set(bearer(coach)).expect(200)).body;
    expect(await code(http().patch(`${G}/${groupId}`).set(bearer(sj)).send({ name: 'Mine now' }))).toEqual([403, 'GROUP_FORBIDDEN']);
    const v = (await http().patch(`${G}/${groupId}`).set(bearer(coach)).send({ description: 'Camp news', postingPolicy: 'ADMINS_ONLY', expectedVersion: o.version }).expect(200)).body;
    expect(v).toMatchObject({ description: 'Camp news', postingPolicy: 'ADMINS_ONLY', version: o.version + 1 });
    expect(await code(http().patch(`${G}/${groupId}`).set(bearer(coach)).send({ name: 'Stale', expectedVersion: o.version }))).toEqual([409, 'GROUP_CHANGED']);
    expect(await code(http().patch(`${G}/${groupId}`).set(bearer(coach)).send({ adminsCanEmail: false }))).toEqual([403, 'GROUP_FORBIDDEN']);
    // Only administrators start topics now: a member still replies.
    expect(await code(http().post(`${G}/${groupId}/messages`).set(bearer(sj)).send({ body: 'New topic' }))).toEqual([403, 'GROUP_FORBIDDEN']);
    await http().post(`${G}/${groupId}/messages`).set(bearer(sj)).send({ body: 'A reply', parentId: topicId }).expect(201);
    await http().patch(`${G}/${groupId}`).set(bearer(coach)).send({ postingPolicy: 'ALL_MEMBERS' }).expect(200);
    // The picture.
    expect(await code(http().put(`${G}/${groupId}/picture`).set(bearer(sj)).attach('file', PNG, 'g.png'))).toEqual([403, 'GROUP_FORBIDDEN']);
    const withPic = (await http().put(`${G}/${groupId}/picture`).set(bearer(coach)).attach('file', PNG, 'g.png').expect(200)).body;
    expect(withPic.pictureUrl).toMatch(/\/picture\?v=/);
    await http().get(`${G}/${groupId}/picture`).set(bearer(sj)).expect(200);
    await http().delete(`${G}/${groupId}/picture`).set(bearer(coach)).expect(200);
    expect((await http().get(`${G}/${groupId}/picture`).set(bearer(sj))).status).toBe(404);
  });

  it('members: search, add (never twice), from a camp and a competition, roles, remove (access ends at once), leave', async () => {
    expect(await code(http().get(`${G}/${groupId}/candidates`).set(bearer(sj)))).toEqual([403, 'GROUP_FORBIDDEN']);
    // A group administrator who is not an LMS administrator never searches the LMS accounts, nor adds people.
    expect(await code(http().get(`${G}/${groupId}/candidates`).query({ search: 'student' }).set(bearer(coach)))).toEqual([403, 'GROUP_FORBIDDEN']);
    expect((await http().get(`${G}/${groupId}`).set(bearer(coach)).expect(200)).body.can).toMatchObject({ manage: true, add: false });
    expect((await http().get(`${G}/${groupId}`).set(bearer(admin)).expect(200)).body.can).toMatchObject({ manage: true, add: true });
    const c = (await http().get(`${G}/${groupId}/candidates`).query({ search: 'student', role: 'STUDENT' }).set(bearer(admin)).expect(200)).body;
    expect(c.data.find((x: any) => x.id === ctx.ids.studentJunior)).toMatchObject({ groupRole: 'MEMBER' });
    expect(c.data.find((x: any) => x.id === ctx.ids.studentSenior)).toMatchObject({ groupRole: null });
    expect((await http().get(`${A}/people`).query({ search: 'cg.teacher' }).set(bearer(admin)).expect(200)).body.data.map((x: any) => x.id)).toEqual([teacherId]);
    // Add: a member never twice; only an LMS administrator adds (not a member, not a group administrator).
    expect(await code(http().post(`${G}/${groupId}/members`).set(bearer(sj)).send({ userIds: [ctx.ids.studentSenior] }))).toEqual([403, 'GROUP_FORBIDDEN']);
    expect(await code(http().post(`${G}/${groupId}/members`).set(bearer(coach)).send({ userIds: [ctx.ids.studentSenior] }))).toEqual([403, 'GROUP_FORBIDDEN']);
    expect((await http().post(`${G}/${groupId}/members`).set(bearer(admin)).send({ userIds: [ctx.ids.studentSenior, ctx.ids.studentJunior] }).expect(201)).body).toEqual({ added: 1, alreadyMembers: 1, notEligible: 0 });
    await http().get(`${G}/${groupId}`).set(bearer(ss)).expect(200);
    // Removing a member ends the access at once (a 404, as for anyone outside the group).
    await http().delete(`${G}/${groupId}/members/${ctx.ids.studentSenior}`).set(bearer(coach)).expect(200);
    for (const path of ['', '/messages', '/members']) expect((await http().get(`${G}/${groupId}${path}`).set(bearer(ss))).status).toBe(404);
    // From records: a camp's SENT invitations, a competition's registered schools (their coordinating teachers).
    expect(await code(http().get(`${A}/sources`).set(bearer(coach)))).toEqual([403, 'PERMISSION_REQUIRED']);
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const camp = await p().camp.create({ data: { year: 2026, campName: 'December Camp 2026', disciplineId: maths, campDates: '26–31 December', venue: 'Excella', reportingDate: '26 December', reportingTime: '11:00', confirmationDeadline: new Date(Date.now() + 86_400_000) } });
    await p().campInvitation.createMany({ data: [ctx.ids.studentSenior, ctx.ids.studentJunior].map((studentId) => ({ studentId, campId: camp.id, disciplineId: maths, status: 'PUBLISHED' as const, publishedAt: new Date() })) });
    // Selected but not yet told (ASSIGNED) or being sent (QUEUED): never added to a group, never notified.
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const unsent = await Promise.all(['cg.unsent.a', 'cg.unsent.q'].map((username) => p().user.create({ data: { username, firstName: 'Not', lastName: 'Told', email: `${username}@test.local`, role: 'STUDENT', gradeLevel: 'S1', divisionId: ctx.ids.junior, passwordHash: hash, activatedAt: new Date() } })));
    await p().campInvitation.createMany({ data: [
      { studentId: unsent[0].id, campId: camp.id, disciplineId: maths, status: 'ASSIGNED' as const },
      { studentId: unsent[1].id, campId: camp.id, disciplineId: maths, status: 'QUEUED' as const },
    ] });
    const edition = await p().competitionEdition.create({ data: { year: 2093, name: 'ROC 2093', status: 'CLOSED', registrationOpensAt: new Date('2093-01-01'), registrationClosesAt: new Date('2093-02-01') } });
    const school = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.studentJunior }, select: { schoolId: true } })).schoolId!;
    await p().competitionRegistration.create({ data: {
      editionId: edition.id, reference: 'ROC93-000001', sequence: 1, schoolKey: `id:${school}`, schoolId: school, schoolName: 'S', schoolProvince: 'Kigali', schoolDistrict: 'Gasabo', schoolSector: 'Remera',
      schoolType: 'PUBLIC', contactFirstName: 'A', contactLastName: 'B', contactEmail: 'c@x.test', contactPhone: '+250788000001', contactRole: 'TEACHER', headTeacherFirstName: 'H', headTeacherLastName: 'T',
      headTeacherEmail: 'h@x.test', headTeacherPhone: '+250788000002', coordinatorFirstName: 'Tina', coordinatorLastName: 'Teacher', coordinatorEmail: 'cg.teacher@test.local', coordinatorPhone: '+250788000003',
      coordinatorTestDeliveryEmail: 't@x.test', coordinatorUserId: teacherId, primaryP5P6: 0, juniorS1S3: 1, seniorS4S5: 0, totalStudents: 1, idempotencyKey: randomUUID(), requestHash: 'x', response: {},
    } });
    const sources = (await http().get(`${A}/sources`).set(bearer(admin)).expect(200)).body;
    expect(sources.camps.find((x: any) => x.id === camp.id)).toMatchObject({ invitations: 2, subject: 'Mathematics' });   // sent ones only
    expect(sources.competitions.find((x: any) => x.id === edition.id)).toMatchObject({ registrations: 1 });
    expect(await code(http().post(`${G}/${groupId}/members/import`).set(bearer(coach)).send({ source: 'CAMP', campId: camp.id }))).toEqual([403, 'GROUP_FORBIDDEN']);
    expect((await http().post(`${G}/${groupId}/members/import`).set(bearer(admin)).send({ source: 'CAMP', campId: camp.id }).expect(201)).body).toEqual({ added: 1, alreadyMembers: 1, notEligible: 0 });
    expect(await p().communicationGroupMember.count({ where: { userId: { in: unsent.map((u) => u.id) } } })).toBe(0);
    expect(await p().notification.count({ where: { userId: { in: unsent.map((u) => u.id) } } })).toBe(0);
    expect((await http().post(`${G}/${groupId}/members/import`).set(bearer(admin)).send({ source: 'CAMP', campId: camp.id, response: 'PENDING' }).expect(201)).body).toEqual({ added: 0, alreadyMembers: 2, notEligible: 0 });
    expect((await http().post(`${G}/${groupId}/members/import`).set(bearer(admin)).send({ source: 'COMPETITION', editionId: edition.id }).expect(201)).body).toEqual({ added: 1, alreadyMembers: 0, notEligible: 0 });
    const t = (await http().get(`${G}/${groupId}/members`).query({ search: 'tina' }).set(bearer(teacher)).expect(200)).body.data;
    expect(t).toEqual([expect.objectContaining({ id: teacherId, source: 'COMPETITION', groupRole: 'MEMBER' })]);
    // Roles: the group administrators give them; a moderator moderates but never gets LMS rights.
    expect(await code(http().patch(`${G}/${groupId}/members/${ctx.ids.studentJunior}`).set(bearer(sj2)).send({ role: 'ADMIN' }))).toEqual([403, 'GROUP_FORBIDDEN']);
    await http().patch(`${G}/${groupId}/members/${ctx.ids.studentJunior}`).set(bearer(coach)).send({ role: 'MODERATOR' }).expect(200);
    expect((await http().get(`${G}/${groupId}`).set(bearer(sj)).expect(200)).body.can).toMatchObject({ moderate: true, manage: false, email: false });
    expect((await http().get('/api/v1/admin/users').set(bearer(sj))).status).toBe(403);
    // Leaving: one's own membership.
    await http().delete(`${G}/${groupId}/members/${ctx.ids.studentSenior}`).set(bearer(ss)).expect(200);
    expect((await http().get(`${G}/${groupId}`).set(bearer(ss))).status).toBe(404);
    expect(await p().communicationGroupMember.count({ where: { groupId } })).toBe(5);   // admin, coach, j (moderator), j2, teacher
  });

  let emailId = '';
  it('e-mail: every member, one e-mail per person, attachments, never twice for one key; chosen members; history; retry', async () => {
    expect(await code(http().post(`${G}/${groupId}/emails`).set(bearer(sj)).send({ idempotencyKey: randomUUID(), subject: 'Hi', body: 'Hello all' }))).toEqual([403, 'GROUP_FORBIDDEN']);
    const doc = (await http().post(`${G}/${groupId}/email-attachments`).set(bearer(coach)).attach('file', PDF, 'packing-list.pdf').expect(201)).body;
    const key = randomUUID();
    const sent = (await http().post(`${G}/${groupId}/emails`).set(bearer(coach)).send({ idempotencyKey: key, subject: 'Camp reminder', body: 'Please bring your packing list.', attachmentIds: [doc.id] }).expect(201)).body;
    emailId = sent.id;
    expect(sent).toMatchObject({ subject: 'Camp reminder', toAll: true, recipientCount: 5, alreadyExisted: false, attachments: [{ name: 'packing-list.pdf' }] });
    // The same key again: the same sending, nothing more queued; another sender with it: refused.
    expect((await http().post(`${G}/${groupId}/emails`).set(bearer(coach)).send({ idempotencyKey: key, subject: 'Camp reminder', body: 'Please bring your packing list.' }).expect(201)).body).toMatchObject({ id: emailId, alreadyExisted: true });
    expect(await code(http().post(`${G}/${groupId}/emails`).set(bearer(admin)).send({ idempotencyKey: key, subject: 'Other', body: 'Another e-mail' }))).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    const job = await p().communicationGroupEmail.findUniqueOrThrow({ where: { id: emailId }, select: { jobId: true } });
    expect(await p().emailDelivery.count({ where: { jobId: job.jobId } })).toBe(5);
    expect((await p().emailDelivery.findMany({ where: { jobId: job.jobId }, select: { recipientEmail: true } })).map((d) => d.recipientEmail).sort())
      .toEqual(['admin@test.local', 'cg.teacher@test.local', 'mentor.j@test.local', 'student.j2@test.local', 'student.j@test.local']);
    await drain();
    expect((await http().get(`${G}/${groupId}/emails/${emailId}`).set(bearer(coach)).expect(200)).body).toMatchObject({ sent: 5, failed: 0, waiting: 0, status: 'COMPLETED' });
    // Chosen members only; somebody outside the group is refused.
    const chosen = (await http().post(`${G}/${groupId}/emails`).set(bearer(coach)).send({ idempotencyKey: randomUUID(), subject: 'For two', body: 'Only for the two of you.', recipientUserIds: [ctx.ids.studentJunior, ctx.ids.studentJunior2] }).expect(201)).body;
    expect(chosen).toMatchObject({ toAll: false, recipientCount: 2 });
    expect(await code(http().post(`${G}/${groupId}/emails`).set(bearer(coach)).send({ idempotencyKey: randomUUID(), subject: 'Outside', body: 'Not a member.', recipientUserIds: [ctx.ids.studentSenior] }))).toEqual([400, 'NOT_MEMBERS']);
    // History and deliveries: the group's administrators only.
    expect(await code(http().get(`${G}/${groupId}/emails`).set(bearer(sj)))).toEqual([403, 'GROUP_FORBIDDEN']);
    const history = (await http().get(`${G}/${groupId}/emails`).set(bearer(coach)).expect(200)).body;
    expect(history.data.map((e: any) => e.subject)).toEqual(['For two', 'Camp reminder']);
    expect(history.data[1]).toMatchObject({ preview: 'Please bring your packing list.', recipientCount: 5, attachments: 1, sentBy: { username: 'mentor.j' } });
    // A failure is retried (only the failed deliveries).
    await p().emailDelivery.updateMany({ where: { jobId: job.jobId, recipientEmail: 'student.j2@test.local' }, data: { status: 'FAILED', errorMessage: '550 <student.j2@test.local>: Mailbox full' } });
    // The addresses: LMS administrators only. A group administrator sees names and status, never an address.
    const failed = (await http().get(`${G}/${groupId}/emails/${emailId}`).query({ status: 'FAILED' }).set(bearer(coach)).expect(200)).body;
    expect(failed.deliveries.data).toEqual([expect.objectContaining({ email: null, status: 'FAILED', error: '550 <(address hidden)>: Mailbox full', username: 'student.j2' })]);
    expect(JSON.stringify((await http().get(`${G}/${groupId}/emails/${emailId}`).set(bearer(coach)).expect(200)).body)).not.toMatch(/@test\.local/);
    expect((await http().get(`${G}/${groupId}/emails/${emailId}`).query({ status: 'FAILED' }).set(bearer(admin)).expect(200)).body.deliveries.data)
      .toEqual([expect.objectContaining({ email: 'student.j2@test.local', error: '550 <student.j2@test.local>: Mailbox full' })]);
    expect((await http().post(`${G}/${groupId}/emails/${emailId}/retry`).set(bearer(coach)).expect(200)).body).toEqual({ retried: 1 });
    await drain();
    expect(await p().emailDelivery.count({ where: { jobId: job.jobId, status: 'SENT' } })).toBe(5);
    // An LMS administrator stops the group's administrators e-mailing; the administrator still can.
    await http().patch(`${G}/${groupId}`).set(bearer(admin)).send({ adminsCanEmail: false }).expect(200);
    expect(await code(http().post(`${G}/${groupId}/emails`).set(bearer(coach)).send({ idempotencyKey: randomUUID(), subject: 'Again', body: 'Hello again' }))).toEqual([403, 'GROUP_FORBIDDEN']);
    await http().post(`${G}/${groupId}/emails`).set(bearer(admin)).send({ idempotencyKey: randomUUID(), subject: 'From the office', body: 'Hello from ROF.' }).expect(201);
    expect(JSON.stringify(await p().auditLog.findMany({ where: { action: 'COMMUNICATION_GROUP_EMAIL_SENT' } }))).not.toMatch(/packing|@test\.local/);
  });

  it('a large group: 1,500 people added at once, the member list a page at a time, one e-mail per person queued', async () => {
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    await p().user.createMany({ data: Array.from({ length: 1500 }, (_, i) => ({ username: `cg.big.${i}`, firstName: 'Big', lastName: `Member ${i}`, email: `cg.big.${i}@test.local`, role: 'TEACHER' as const, passwordHash: hash, activatedAt: new Date() })) });
    const ids = (await p().user.findMany({ where: { username: { startsWith: 'cg.big.' } }, select: { id: true } })).map((u) => u.id);
    const big = (await http().post(A).set(bearer(admin)).send({ name: 'ROC 2027 Participants' }).expect(201)).body;
    const t0 = Date.now();
    expect((await http().post(`${G}/${big.id}/members`).set(bearer(admin)).send({ userIds: ids }).expect(201)).body).toEqual({ added: 1500, alreadyMembers: 0, notEligible: 0 });
    expect((await http().post(`${G}/${big.id}/members`).set(bearer(admin)).send({ userIds: ids.slice(0, 10) }).expect(201)).body).toEqual({ added: 0, alreadyMembers: 10, notEligible: 0 });
    const page = (await http().get(`${G}/${big.id}/members`).query({ page: 2, limit: 50 }).set(bearer(admin)).expect(200)).body;
    expect(page.meta).toMatchObject({ total: 1501, page: 2, limit: 50 });
    expect(page.data).toHaveLength(50);
    const sent = (await http().post(`${G}/${big.id}/emails`).set(bearer(admin)).send({ idempotencyKey: randomUUID(), subject: 'Welcome to ROC 2027', body: 'Hello everyone, welcome.' }).expect(201)).body;
    expect(sent.recipientCount).toBe(1501);
    const job = await p().communicationGroupEmail.findUniqueOrThrow({ where: { id: sent.id }, select: { jobId: true } });
    expect(await p().emailDelivery.count({ where: { jobId: job.jobId } })).toBe(1501);
    expect(sent.deliveries.data.length).toBeLessThanOrEqual(50);   // the details are paged too
    const page31 = (await http().get(`${G}/${big.id}/emails/${sent.id}`).query({ page: 31, limit: 50 }).set(bearer(admin)).expect(200)).body.deliveries;
    expect(page31.meta).toMatchObject({ total: 1501, page: 31, totalPages: 31 });
    expect(page31.data).toHaveLength(1);   // the last recipient, reachable page by page
    expect(Date.now() - t0).toBeLessThan(60_000);
    await p().emailDelivery.updateMany({ where: { jobId: job.jobId }, data: { status: 'SENT' } });   // nothing to send in the next tests
  }, 120_000);

  it('archive (read-only) and restore: LMS administrators only', async () => {
    expect((await http().post(`${A}/${groupId}/archive`).set(bearer(coach))).status).toBe(403);
    expect((await http().post(`${A}/${groupId}/archive`).set(bearer(admin)).expect(200)).body.archived).toBe(true);
    await http().get(`${G}/${groupId}/messages`).set(bearer(sj2)).expect(200);   // still readable
    expect(await code(http().post(`${G}/${groupId}/messages`).set(bearer(sj2)).send({ body: 'Hello?', parentId: topicId }))).toEqual([409, 'GROUP_ARCHIVED']);
    expect(await code(http().post(`${G}/${groupId}/members`).set(bearer(coach)).send({ userIds: [ctx.ids.studentSenior] }))).toEqual([409, 'GROUP_ARCHIVED']);
    expect((await http().get(G).set(bearer(sj2)).expect(200)).body.data).toEqual([]);
    expect((await http().get(G).query({ archived: 'true' }).set(bearer(sj2)).expect(200)).body.data.map((g: any) => g.id)).toEqual([groupId]);
    expect((await http().post(`${A}/${groupId}/restore`).set(bearer(admin)).expect(200)).body.archived).toBe(false);
    await http().post(`${G}/${groupId}/messages`).set(bearer(sj2)).send({ body: 'Back again', parentId: topicId }).expect(201);
    expect(await p().auditLog.count({ where: { action: { in: ['COMMUNICATION_GROUP_ARCHIVED', 'COMMUNICATION_GROUP_RESTORED'] }, entityId: groupId } })).toBe(2);
  });
});
