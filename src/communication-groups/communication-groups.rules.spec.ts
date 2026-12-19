/**
 * Communication Groups (owner 2026-12-13): who may do what in a group; how members see each other; text and keys.
 */
import {
  cleanPoll, cleanText, displayNameFor, groupAccess, groupLink, mayGiveRole, mentionsIn, pinNotificationKey, pollOpen, postsNotificationKey, preview,
  redactEmails, type GroupAccessInput,
} from './communication-groups.rules.js';

const base: GroupAccessInput = { manager: false, role: 'MEMBER', archived: false, postingPolicy: 'ALL_MEMBERS', adminsCanEmail: true };

describe('Communication Groups: access', () => {
  it('a non-member who is not a manager sees nothing', () => {
    expect(groupAccess({ ...base, role: null })).toMatchObject({ view: false, manage: false, moderate: false, post: false, reply: false, email: false, emailHistory: false });
  });

  it('a member discusses, never manages, moderates or e-mails', () => {
    expect(groupAccess(base)).toEqual({ view: true, manage: false, add: false, moderate: false, post: true, reply: true, announce: false, email: false, emailHistory: false, assignAdmins: false, archive: false });
  });

  it('"only administrators start topics": members still reply; moderators and administrators post', () => {
    const g = { ...base, postingPolicy: 'ADMINS_ONLY' as const };
    expect(groupAccess(g)).toMatchObject({ post: false, reply: true });
    expect(groupAccess({ ...g, role: 'MODERATOR' })).toMatchObject({ post: true, moderate: true, manage: false, announce: false });
    expect(groupAccess({ ...g, role: 'ADMIN' })).toMatchObject({ post: true, manage: true, announce: true });
  });

  it("a group administrator e-mails only while the group allows it; a manager always (never in an archived group)", () => {
    expect(groupAccess({ ...base, role: 'ADMIN' }).email).toBe(true);
    expect(groupAccess({ ...base, role: 'ADMIN', adminsCanEmail: false })).toMatchObject({ email: false, emailHistory: true });
    expect(groupAccess({ ...base, role: null, manager: true, adminsCanEmail: false })).toMatchObject({ view: true, email: true, manage: true, archive: true });
    expect(groupAccess({ ...base, role: 'ADMIN', archived: true })).toMatchObject({ view: true, email: false, manage: false, post: false, reply: false, emailHistory: true });
  });

  it('only a manager archives or restores; an archived group stays readable', () => {
    expect(groupAccess({ ...base, role: 'ADMIN' }).archive).toBe(false);
    expect(groupAccess({ ...base, manager: true, archived: true })).toMatchObject({ view: true, archive: true, manage: false, moderate: false });
  });

  it('adding people (searching LMS accounts, camps, competitions): LMS administrators only, never a group role', () => {
    expect(groupAccess({ ...base, role: 'ADMIN' })).toMatchObject({ manage: true, add: false });
    expect(groupAccess({ ...base, role: 'MODERATOR' }).add).toBe(false);
    expect(groupAccess({ ...base, role: null, manager: true }).add).toBe(true);
    expect(groupAccess({ ...base, role: 'ADMIN', manager: true }).add).toBe(true);
    expect(groupAccess({ ...base, manager: true, archived: true }).add).toBe(false);
  });

  it('giving roles: the group administration gives any role; nobody else gives any', () => {
    const admin = groupAccess({ ...base, role: 'ADMIN' });
    expect(['MEMBER', 'MODERATOR', 'ADMIN'].map((r) => mayGiveRole(admin, r as never))).toEqual([true, true, true]);
    const moderator = groupAccess({ ...base, role: 'MODERATOR' });
    expect(['MEMBER', 'MODERATOR', 'ADMIN'].map((r) => mayGiveRole(moderator, r as never))).toEqual([false, false, false]);
  });
});

describe('Communication Groups: how members see each other', () => {
  const student = { id: 's1', role: 'STUDENT', firstName: 'Aline', lastName: 'Uwase' };
  it('another student sees a student as first name and initial; staff and the student see the full name', () => {
    expect(displayNameFor({ id: 's2', role: 'STUDENT' }, student)).toBe('Aline U.');
    expect(displayNameFor({ id: 's1', role: 'STUDENT' }, student)).toBe('Aline Uwase');
    expect(displayNameFor({ id: 'a', role: 'ADMIN' }, student)).toBe('Aline Uwase');
    expect(displayNameFor({ id: 's2', role: 'STUDENT' }, { ...student, role: 'MENTOR' })).toBe('Aline Uwase');
  });
});

describe('Communication Groups: text, previews, keys and links', () => {
  it('text is trimmed, control characters removed, line breaks kept, cut to the limit', () => {
    expect(cleanText('  Hello\u0000 world\r\nsecond line  ', 100)).toBe('Hello world\nsecond line');
    expect(cleanText('abcdef', 3)).toBe('abc');
    expect(cleanText(null, 10)).toBe('');
  });
  it('a preview is one line, shortened with an ellipsis', () => {
    expect(preview('a\n\nb   c')).toBe('a b c');
    expect(preview('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
  });
  it('"new messages" notifications: one key per group and hour', () => {
    const a = postsNotificationKey('g', new Date('2026-12-13T10:05:00Z'));
    expect(a).toBe(postsNotificationKey('g', new Date('2026-12-13T10:59:59Z')));
    expect(a).not.toBe(postsNotificationKey('g', new Date('2026-12-13T11:00:00Z')));
    expect(a).not.toBe(postsNotificationKey('h', new Date('2026-12-13T10:05:00Z')));
  });
  it('e-mail addresses are taken out of a provider error shown to a group administrator', () => {
    expect(redactEmails('550 5.1.1 <Aline.U@school.rw>: mailbox unavailable')).toBe('550 5.1.1 <(address hidden)>: mailbox unavailable');
    expect(redactEmails('Mailbox full')).toBe('Mailbox full');
    expect(redactEmails(null)).toBeNull();
  });
  it('a pinned message is announced once, whatever the pins and unpins', () => {
    expect(pinNotificationKey('m1')).toBe(pinNotificationKey('m1'));
    expect(pinNotificationKey('m1')).not.toBe(pinNotificationKey('m2'));
  });
  it('links are role-neutral', () => {
    expect(groupLink('g1')).toBe('/communication-groups/g1');
    expect(groupLink('g1', 'discussions')).toBe('/communication-groups/g1?tab=discussions');
  });
});

describe('Group chat (owner 2026-12-19): @tags, choice questions', () => {
  it('finds @username tags and @all; never an e-mail address; case and a trailing full stop ignored', () => {
    expect(mentionsIn('Hello @all, @Grace.Uwase and @eric_m. See you!')).toEqual({ usernames: ['grace.uwase', 'eric_m'], all: true });
    expect(mentionsIn('Write to ann@example.org')).toEqual({ usernames: [], all: false });
    expect(mentionsIn('@alice.n')).toEqual({ usernames: ['alice.n'], all: false });
    expect(mentionsIn('(@bob) and @bob again')).toEqual({ usernames: ['bob'], all: false });
    expect(mentionsIn('no tags @ here, @a')).toEqual({ usernames: [], all: false });
  });

  it('a choice question: trimmed, 2 to 10 distinct options, plain reasons otherwise', () => {
    expect(cleanPoll({ question: '  Which camp?  ', options: [' Mathematics Camp ', '', 'Computing  Camp'] })).toEqual({ question: 'Which camp?', options: ['Mathematics Camp', 'Computing Camp'] });
    expect(cleanPoll({ question: 'Which?', options: ['Yes'] })).toMatch(/at least 2 options/);
    expect(cleanPoll({ question: 'Which?', options: ['Yes', 'yes'] })).toMatch(/there twice/);
    expect(cleanPoll({ question: 'Which?', options: Array.from({ length: 11 }, (_, i) => `Option ${i}`) })).toMatch(/at most 10 options/);
    expect(cleanPoll({ question: 'x', options: ['A', 'B'] })).toMatch(/Write the question/);
    expect(cleanPoll({ question: 'Which?', options: ['A', 'B'.repeat(121)] })).toMatch(/at most 120 characters/);
  });

  it('a question is open until closed by hand or its closing time has passed', () => {
    const now = new Date('2026-12-19T10:00:00Z');
    expect(pollOpen({ closedAt: null, closesAt: null }, now)).toBe(true);
    expect(pollOpen({ closedAt: null, closesAt: new Date('2026-12-19T12:00:00Z') }, now)).toBe(true);
    expect(pollOpen({ closedAt: null, closesAt: new Date('2026-12-19T09:00:00Z') }, now)).toBe(false);
    expect(pollOpen({ closedAt: new Date('2026-12-19T08:00:00Z'), closesAt: null }, now)).toBe(false);
  });
});
