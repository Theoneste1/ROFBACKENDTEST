/**
 * Communication Groups (owner 2026-12-13): the rules, with no database access (unit-tested in
 * communication-groups.rules.spec.ts).
 *
 * Who may do what in one group. "Manager" = a holder of communicationGroups.manage (Administrators and Super
 * Administrators by default): every group, even without being a member. Inside a group:
 *  - MEMBER: read, discuss (start a topic when the group allows it, always reply), report, see the other members;
 *  - MODERATOR: also pin, hide and restore messages, resolve reports, delete anyone's message;
 *  - ADMIN: also the group's settings, picture, members' roles and removing members, announcements, e-mails (when
 *    the group allows its administrators to e-mail) and the e-mail history (names and delivery status; the
 *    addresses only for managers).
 * Adding people to a group (searching every LMS account, taking a camp's or a competition's people) is for managers
 * only (review 2026-12-13): a group role never opens the LMS user directory.
 * A group role is never an LMS permission outside the group. An archived group is read-only for everyone; only a
 * manager restores it. Anyone else (not a member, not a manager) gets a 404: a group is never revealed by its id.
 */

export type GroupRole = 'MEMBER' | 'MODERATOR' | 'ADMIN';
export type PostingPolicy = 'ALL_MEMBERS' | 'ADMINS_ONLY';

export interface GroupAccessInput {
  /** The caller holds communicationGroups.manage. */
  manager: boolean;
  /** The caller's role in the group, or null when not a member. */
  role: GroupRole | null;
  archived: boolean;
  postingPolicy: PostingPolicy;
  adminsCanEmail: boolean;
}

export interface GroupAccess {
  /** May open the group at all (else 404). */
  view: boolean;
  manage: boolean;
  /** May search LMS accounts and add people to the group (managers only). */
  add: boolean;
  moderate: boolean;
  /** May start a discussion topic. */
  post: boolean;
  /** May reply to a topic. */
  reply: boolean;
  announce: boolean;
  email: boolean;
  /** May see the e-mail history. */
  emailHistory: boolean;
  /** May change who is a group ADMIN (and the e-mail switch). */
  assignAdmins: boolean;
  archive: boolean;
}

export function groupAccess(a: GroupAccessInput): GroupAccess {
  const view = a.manager || a.role !== null;
  const manage = a.manager || a.role === 'ADMIN';
  const moderate = manage || a.role === 'MODERATOR';
  const open = !a.archived;
  const member = a.role !== null;
  return {
    view,
    manage: manage && open,
    add: a.manager && open,
    moderate: moderate && open,
    post: open && (member || a.manager) && (a.postingPolicy === 'ALL_MEMBERS' || moderate),
    reply: open && (member || a.manager),
    announce: manage && open,
    email: open && (a.manager || (a.role === 'ADMIN' && a.adminsCanEmail)),
    emailHistory: manage,
    assignAdmins: manage && open,
    archive: a.manager,
  };
}

/** The people a caller may give a role to: an ADMIN only by someone who may assign administrators. */
export function mayGiveRole(access: GroupAccess, role: GroupRole): boolean {
  if (!access.manage) return false;
  return role === 'ADMIN' ? access.assignAdmins : true;
}

/**
 * The name another member sees (owner 2026-12-13: usernames and pictures visible to everyone in the group). A student
 * shown to another student keeps the LMS rule of the discussions: first name and the initial of the last name; every
 * other viewer sees the full name. The username is always shown.
 */
export function displayNameFor(viewer: { id: string; role: string }, person: { id: string; role: string; firstName: string; lastName: string }): string {
  const first = person.firstName.replace(/\s+/g, ' ').trim();
  const last = person.lastName.replace(/\s+/g, ' ').trim();
  if (viewer.role === 'STUDENT' && person.role === 'STUDENT' && viewer.id !== person.id) {
    return [first, last ? `${last[0]}.` : ''].filter(Boolean).join(' ');
  }
  return [first, last].filter(Boolean).join(' ');
}

export const GROUP_NAME_MAX = 120;
export const GROUP_DESCRIPTION_MAX = 1000;
export const MESSAGE_MAX = 5000;
export const REPORT_REASON_MAX = 500;
export const MAX_MESSAGE_ATTACHMENTS = 5;
export const MAX_EMAIL_ATTACHMENTS = 5;
export const MAX_ADD_AT_ONCE = 2000;
/** E-mails: the existing outbox limits (one e-mail per person). */
export const EMAIL_SUBJECT_MIN = 2;
export const EMAIL_SUBJECT_MAX = 200;
export const EMAIL_BODY_MIN = 5;
export const EMAIL_BODY_MAX = 10_000;

/** Text as stored: trimmed, control characters (except line breaks and tabs) removed, at most `max` characters. */
export function cleanText(text: string | null | undefined, max: number): string {
  return (text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

/** A one-line preview of a message or an e-mail. */
export function preview(text: string, max = 140): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export const isUsableEmail = (email: string | null | undefined): email is string => !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** The hour bucket of "new messages" notifications: at most one per group and hour (members are never flooded). */
export function postsNotificationKey(groupId: string, at: Date): string {
  return `communication-group-posts:${groupId}:${at.toISOString().slice(0, 13)}`;
}

/** "Pinned in <group>": told once per message (a later unpin and pin again tells nobody twice). */
export const pinNotificationKey = (messageId: string) => `communication-group-pin:${messageId}`;

/** A provider's error without the addresses in it (the delivery list of a group administrator who is not a manager). */
export function redactEmails(text: string | null): string | null {
  return text === null ? null : text.replace(/[^\s<>@"',;:()]+@[^\s<>@"',;:()]+\.[^\s<>@"',;:()]+/g, '(address hidden)');
}

/** The role-neutral link of a group (the website maps it to the reader's portal). */
export const groupLink = (groupId: string, tab?: string) => `/communication-groups/${groupId}${tab ? `?tab=${tab}` : ''}`;

// ── Group chat (owner 2026-12-19): reactions, @mentions, choice questions ────────────────────────────────────────

/** The reactions a member can add to a message (one of each kind per member). */
export const REACTION_TYPES = ['LIKE', 'LOVE', 'CELEBRATE', 'LAUGH', 'QUESTION'] as const;
export type ReactionType = (typeof REACTION_TYPES)[number];

/** Choice questions: 2 to 10 options of at most 120 characters, a question of at most 300. */
export const POLL_QUESTION_MAX = 300;
export const POLL_OPTION_MAX = 120;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 10;

/**
 * The @tags of a message: the usernames written as "@name" (lower case, without a trailing full stop or dash) and
 * whether it tags @all. A tag must start the text or follow a space or punctuation, so an e-mail address
 * ("ann@example.org") tags nobody.
 */
export function mentionsIn(body: string): { usernames: string[]; all: boolean } {
  const names = new Set<string>();
  let all = false;
  for (const m of body.matchAll(/(^|[^a-z0-9._@-])@([a-z0-9._-]{2,40})/gi)) {
    const name = m[2].toLowerCase().replace(/[.-]+$/, '');
    if (name === 'all') all = true;
    else if (name.length >= 2) names.add(name);
  }
  return { usernames: [...names], all };
}

/** A choice question as stored: trimmed text, 2–10 distinct options (same text ignoring case counts once). */
export function cleanPoll(input: { question: string; options: string[] }): { question: string; options: string[] } | string {
  const question = cleanText(input.question, POLL_QUESTION_MAX + 1);
  if (question.length < 2) return 'Write the question (at least 2 characters).';
  if (question.length > POLL_QUESTION_MAX) return `A question can have at most ${POLL_QUESTION_MAX} characters.`;
  const seen = new Set<string>();
  const options: string[] = [];
  for (const raw of input.options) {
    const o = cleanText(raw, POLL_OPTION_MAX + 1).replace(/\s+/g, ' ');
    if (!o) continue;
    if (o.length > POLL_OPTION_MAX) return `An option can have at most ${POLL_OPTION_MAX} characters.`;
    const key = o.toLowerCase();
    if (seen.has(key)) return `The option "${o}" is there twice. Remove one.`;
    seen.add(key);
    options.push(o);
  }
  if (options.length < POLL_OPTIONS_MIN) return `Give at least ${POLL_OPTIONS_MIN} options.`;
  if (options.length > POLL_OPTIONS_MAX) return `A question can have at most ${POLL_OPTIONS_MAX} options.`;
  return { question, options };
}

/** A question is open until it is closed by hand or its closing time has passed. */
export const pollOpen = (p: { closedAt: Date | null; closesAt: Date | null }, now: Date = new Date()) =>
  !p.closedAt && (!p.closesAt || p.closesAt.getTime() > now.getTime());
