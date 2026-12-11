/**
 * Camp notices (owner 2026-12-11, "Sharing and Access Control"): whenever they choose, the administrator tells chosen
 * people about sent invitations:
 *
 *  - schools: each school's addresses receive ITS OWN students only, with the school's letter (it thanks the school and
 *    lists the students, their Olympiad and camp) and every one of those students' letters attached — over several
 *    e-mails above 30 students — so a school without an LMS account has them all;
 *  - LMS users (Teachers, Coaches, Head Coaches, ROF Staff, Administrators): an e-mail with the students' letters
 *    attached, an in-app notification, and the students on a signed-in page until the notice is withdrawn;
 *  - any typed e-mail address: the e-mail with the letters attached (no LMS access).
 *
 * Nothing is shared automatically: only the invitations chosen, only to the recipients chosen. Every notice and every
 * withdrawal is audited. E-mails go through the outbox; the letters are made when each e-mail is sent. Accidental
 * repeats are never sent twice (see notify).
 */
import { createHash } from 'node:crypto';

import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser, CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma, Role } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isUsableEmail, subjectName } from './camp-invitations.rules.js';
import { CampInvitationsService } from './camp-invitations.service.js';
import { CampLettersService, letterFileName } from './camp-letters.service.js';
import { CampMailerService, letterParts, type SchoolStudentLine } from './camp-mailer.service.js';
import { zip } from '../common/zip.js';

export const CAMP_NOTICE_NOTIFICATION = 'camp.notice.shared';
/** The LMS roles a notice may be shared with (never students: a student sees only their own invitation). */
export const NOTICE_ROLES: Role[] = ['TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN'];
const MAX_INVITATIONS = 5000;
const MAX_EMAILS = 50;
const MAX_USERS = 50;
/** Letters in one ZIP download. */
export const MAX_ZIP_LETTERS = 300;

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();
const RESPONSE_TEXT: Record<string, string> = { PENDING: 'not answered yet', ATTENDING: 'confirmed', DECLINED: 'declined' };

/** Where an LMS user sees what was shared with them. */
export function sharedPageFor(role: Role): string {
  if (role === 'TEACHER') return '/teacher/camp-invitations';
  if (role === 'ADMIN' || role === 'SUPER_ADMIN') return '/admin/camp-invitations';
  return '/mentor/camp-shared';
}

export interface NotifyInput {
  /** The sent invitations to share (or every sent invitation of `campId`). */
  invitationIds?: string[];
  campId?: string;
  /** Notify the students' schools (each its own students). */
  schools?: boolean;
  /** Chosen school addresses: { [schoolId]: e-mail addresses } (the school's default ones otherwise). */
  schoolRecipients?: Record<string, string[]>;
  userIds?: string[];
  emails?: string[];
  message?: string | null;
  /** The sender's one-time key for this submission (a new one per notice): the same key never sends twice. */
  requestKey?: string;
  /** Send an identical notice again on purpose (within DUPLICATE_WINDOW_MS of the first). */
  confirmRepeat?: boolean;
}

export interface NotifyResult {
  noticeId: string; students: number; schools: number; schoolsWithoutAddress: string[]; users: number; emails: number; lettersAttached: boolean;
  /** The answer to an earlier submission with the same key (nothing was sent again). */
  repeated?: boolean;
  /** Recipients still being queued in the background (0 when everything is queued). */
  pending?: number;
}

/** The time a notify request spends queueing recipients; the worker continues after it. */
export const NOTICE_REQUEST_BUDGET_MS = 20_000;
/** A recipient that fails this many times is no longer retried (its notice shows it as failed). */
export const MAX_NOTICE_ATTEMPTS = 10;
/** Notice recipients the background tick queues at most (each in its own transaction). */
const RECIPIENTS_PER_TICK = 50;

/** An identical notice by the same person within this time needs a confirmation. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;

/** What a notice shares with whom: the same students, recipients and message give the same fingerprint. */
export function noticeFingerprint(n: { invitationIds: string[]; schools: boolean; schoolRecipients?: Record<string, string[]>; userIds: string[]; emails: string[]; message: string | null }): string {
  const sorted = (a: string[]) => [...new Set(a.map((x) => x.trim().toLowerCase()))].sort();
  const recipients = Object.entries(n.schoolRecipients ?? {}).map(([k, v]) => [k, sorted(v)] as const).sort(([a], [b]) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify({
    i: sorted(n.invitationIds), s: n.schools, r: recipients, u: sorted(n.userIds), e: sorted(n.emails), m: (n.message ?? '').trim(),
  })).digest('hex');
}

@Injectable()
export class CampNoticesService {
  private readonly logger = new Logger(CampNoticesService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly letters: CampLettersService,
    private readonly mailer: CampMailerService,
    private readonly invitations: CampInvitationsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * The background queueing of notices (review fix 2026-12-12): the recipients a notify request did not finish (a large
   * notice, a crash, a failure) are queued here, each in a transaction of its own and claimed in it — on any number of
   * instances at once, never twice.
   */
  @Interval('camp-notices', 5_000)
  async tick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.running) return;
    this.running = true;
    try {
      await this.drainNotices({ max: RECIPIENTS_PER_TICK });
    } catch (err) {
      this.logger.error(`Camp notice queueing failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** The LMS users a notice may go to (active Teachers, Coaches, Head Coaches, ROF Staff and Administrators). */
  async recipientUsers(search: string) {
    const q = search.trim();
    const words = q.split(/\s+/).filter(Boolean).slice(0, 3);
    const users = await this.prisma.user.findMany({
      where: {
        role: { in: NOTICE_ROLES }, isActive: true,
        AND: words.map((w) => ({ OR: [
          { firstName: { contains: w, mode: 'insensitive' as const } }, { lastName: { contains: w, mode: 'insensitive' as const } },
          { email: { contains: w, mode: 'insensitive' as const } }, { username: { contains: w, mode: 'insensitive' as const } },
        ] })),
      },
      select: { id: true, firstName: true, lastName: true, email: true, role: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }], take: 20,
    });
    return users.map((u) => ({ id: u.id, name: personName(u), email: u.email, role: u.role }));
  }

  /** The sent invitations a notice is about, with what the e-mails and letters show. */
  private async sentInvitations(input: { invitationIds?: string[]; campId?: string }) {
    if (!input.invitationIds?.length && !input.campId) throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_CHOSEN', 'Choose the students (or a camp).');
    const rows = await this.prisma.campInvitation.findMany({
      where: { status: 'PUBLISHED', ...(input.invitationIds?.length ? { id: { in: input.invitationIds } } : { campId: input.campId }) },
      include: {
        student: { select: { firstName: true, lastName: true } }, school: { select: { id: true, name: true, district: true } },
        discipline: { select: { name: true } }, camp: true,
      },
      orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
      take: MAX_INVITATIONS + 1,
    });
    if (rows.length > MAX_INVITATIONS) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY', `At most ${MAX_INVITATIONS} students per notice.`);
    if (!rows.length) throw new AppError(HttpStatus.CONFLICT, 'NOTHING_SENT', 'None of the chosen students has been sent an invitation yet: publish first.');
    return rows;
  }

  /**
   * Send a notice. Accidental repeats (owner 2026-12-11) are never sent twice:
   *  - the same `requestKey` (a double-click, a retried request) returns the first answer, nothing is sent again;
   *  - an identical notice (same students, recipients and message) by the same person within DUPLICATE_WINDOW_MS is
   *    refused (409 DUPLICATE_NOTICE) unless they confirm it (`confirmRepeat`), so it is never sent by accident.
   * Any different notice (other students, recipients or message) goes out at once: follow-ups are never blocked.
   *
   * Reliable for any size (review fix 2026-12-12), in two stages:
   *  1. ONE short transaction records the notice, every camp it covers (CampNoticeCamp) and one row per recipient
   *     (school, person or address) — under the sender's lock, after the duplicate checks. Nothing is queued yet.
   *  2. Each recipient is then queued in a transaction OF ITS OWN (processRecipient): claimed (queuedAt) in the same
   *     transaction that queues its e-mails and notification, so it is done entirely or not at all, and never twice.
   *     The request queues what it can within NOTICE_REQUEST_BUDGET_MS; the worker finishes the rest and retries failures.
   */
  async notify(input: NotifyInput, caller: CallerCtx): Promise<NotifyResult> {
    if (input.requestKey) {
      const seen = await this.prisma.campNotice.findUnique({ where: { requestKey: input.requestKey }, select: { id: true, createdById: true, result: true } });
      if (seen) return this.replay(seen, caller);
    }
    const rows = await this.sentInvitations(input);
    const emails = [...new Set((input.emails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const bad = emails.filter((e) => !isUsableEmail(e));
    if (bad.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_EMAIL', `Not a valid e-mail address: ${bad.slice(0, 3).join(', ')}.`, { invalid: bad });
    if (emails.length > MAX_EMAILS) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY', `At most ${MAX_EMAILS} e-mail addresses per notice.`);
    const userIds = [...new Set(input.userIds ?? [])];
    if (userIds.length > MAX_USERS) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY', `At most ${MAX_USERS} people per notice.`);
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds }, role: { in: NOTICE_ROLES }, isActive: true }, select: { id: true, firstName: true, lastName: true, email: true, role: true } })
      : [];
    if (users.length !== userIds.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_RECIPIENT', 'A chosen person cannot receive camp notices (not found, inactive, or a student).');
    if (!input.schools && !users.length && !emails.length) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_RECIPIENT', 'Choose who to notify: the schools, people in the LMS or e-mail addresses.');
    const message = input.message?.replace(/\p{Cc}/gu, (c) => (c === '\n' ? c : ' ')).trim().slice(0, 2000) || null;

    // Each school: its own students, its addresses (chosen, else the coordinator and the school's e-mail).
    const bySchool = new Map<string, typeof rows>();
    for (const r of rows) if (r.schoolId) bySchool.set(r.schoolId, [...(bySchool.get(r.schoolId) ?? []), r]);
    const schoolTargets: { schoolId: string; name: string; to: string[] }[] = [];
    const schoolsWithoutAddress: string[] = [];
    if (input.schools) {
      const defaults = await this.invitations.defaultRecipients([...bySchool.keys()]);
      const publicationRecipients = new Map((await this.prisma.campPublication.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.publicationId).filter((x): x is string => !!x))] } }, select: { id: true, schoolRecipients: true },
      })).map((p) => [p.id, (p.schoolRecipients ?? {}) as Record<string, string[]>]));
      for (const [schoolId, list] of bySchool) {
        const chosen = input.schoolRecipients?.[schoolId];
        // Default: the school's coordinator and e-mail, plus the addresses chosen for it when these invitations were published.
        const published = [...new Set(list.map((r) => r.publicationId).filter((x): x is string => !!x))]
          .flatMap((id) => publicationRecipients.get(id)?.[schoolId] ?? []);
        const proposed = [...(defaults.get(schoolId) ?? []).map((x) => x.email), ...published];
        const to = [...new Set((chosen ?? proposed).map((e) => e.trim().toLowerCase()).filter(isUsableEmail))].slice(0, 10);
        if (!to.length) { schoolsWithoutAddress.push(list[0].school!.name); continue; }
        schoolTargets.push({ schoolId, name: list[0].school!.name, to });
      }
    }
    const campIds = [...new Set(rows.map((r) => r.campId))].sort();
    const invitationIds = rows.map((r) => r.id);
    const fingerprint = noticeFingerprint({ invitationIds, schools: !!input.schools, schoolRecipients: input.schools ? input.schoolRecipients : undefined, userIds, emails, message });

    // Stage 1: the notice, its camps and its recipients, in one short transaction.
    const outcome = await this.prisma.$transaction(async (tx) => {
      // One notice at a time per sender: a repeated request waits for the first and then sees it.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`camp-notice:${caller.id}`})::bigint)`;
      if (input.requestKey) {
        const seen = await tx.campNotice.findUnique({ where: { requestKey: input.requestKey }, select: { id: true, createdById: true, result: true } });
        if (seen) return { seen };
      }
      if (!input.confirmRepeat) {
        const twin = await tx.campNotice.findFirst({
          where: { createdById: caller.id, fingerprint, createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) } },
          orderBy: { createdAt: 'desc' }, select: { id: true, createdAt: true },
        });
        if (twin) {
          throw new AppError(HttpStatus.CONFLICT, 'DUPLICATE_NOTICE',
            'You sent this same notice (same students, recipients and message) a few minutes ago. Confirm to send it again.', { noticeId: twin.id, sentAt: twin.createdAt });
        }
      }
      const n = await tx.campNotice.create({
        data: { invitationIds, message, createdById: caller.id, requestKey: input.requestKey ?? null, fingerprint, camps: { create: campIds.map((campId) => ({ campId })) } },
      });
      await tx.campNoticeRecipient.createMany({
        data: [
          ...schoolTargets.map((t) => ({ noticeId: n.id, kind: 'SCHOOL' as const, schoolId: t.schoolId, email: t.to.join(', '), label: t.name })),
          ...users.map((u) => ({ noticeId: n.id, kind: 'USER' as const, userId: u.id, email: u.email ?? '', label: personName(u) })),
          ...emails.map((e) => ({ noticeId: n.id, kind: 'EMAIL' as const, email: e, label: e })),
        ],
      });
      const result: NotifyResult = {
        noticeId: n.id, students: rows.length, schools: schoolTargets.length, schoolsWithoutAddress,
        users: users.length, emails: emails.length, lettersAttached: true,
      };
      await tx.campNotice.update({ where: { id: n.id }, data: { result: result as unknown as Prisma.InputJsonValue } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'CAMP_NOTICE_SENT', entity: 'CampNotice', entityId: n.id,
        metadata: { invitations: rows.length, camps: campIds, schools: schoolTargets.length, users: users.map((u) => u.id), emails: emails.length, schoolsWithoutAddress: schoolsWithoutAddress.length, repeatConfirmed: !!input.confirmRepeat },
      }, tx);
      return { result };
    });
    if ('seen' in outcome) return this.replay(outcome.seen!, caller);

    // Stage 2: each recipient in a transaction of its own, within the request's budget; the worker does the rest.
    if (!this.deferQueueing) await this.drainNotices({ noticeId: outcome.result.noticeId, budgetMs: NOTICE_REQUEST_BUDGET_MS });
    return { ...outcome.result, pending: await this.pendingRecipients(outcome.result.noticeId) };
  }

  /** The first answer to a repeated request (the same key): nothing is sent again. */
  private async replay(seen: { id: string; createdById: string | null; result: unknown }, caller: CallerCtx): Promise<NotifyResult> {
    if (seen.createdById !== caller.id || !seen.result) throw new AppError(HttpStatus.CONFLICT, 'REQUEST_KEY_USED', 'This request was already used.');
    return { ...(seen.result as NotifyResult), repeated: true, pending: await this.pendingRecipients(seen.id) };
  }

  /** Test hook: leave every recipient to the worker (simulates a request that ended right after stage 1). */
  deferQueueing = false;

  private pendingRecipients(noticeId: string): Promise<number> {
    return this.prisma.campNoticeRecipient.count({ where: { noticeId, queuedAt: null, withdrawnAt: null } });
  }

  /**
   * Queue the recipients still waiting (of one notice, or of every notice), one transaction each, until the budget or
   * the count is reached. Safe to run anywhere and concurrently: a recipient is claimed in its own transaction. A
   * recipient that fails is left waiting (attempts, lastError) and retried, up to MAX_NOTICE_ATTEMPTS. Returns how many
   * were queued now.
   */
  async drainNotices(o: { noticeId?: string; budgetMs?: number; max?: number } = {}): Promise<number> {
    const started = Date.now();
    const waiting = await this.prisma.campNoticeRecipient.findMany({
      where: { queuedAt: null, withdrawnAt: null, attempts: { lt: MAX_NOTICE_ATTEMPTS }, ...(o.noticeId && { noticeId: o.noticeId }) },
      orderBy: [{ notice: { createdAt: 'asc' } }, { id: 'asc' }], select: { id: true, noticeId: true }, take: o.max ?? 500,
    });
    const brand = waiting.length ? await this.mailer.brand() : null;
    let queued = 0;
    const touched = new Set<string>();
    for (const r of waiting) {
      if (o.budgetMs !== undefined && Date.now() - started > o.budgetMs) break;
      touched.add(r.noticeId);
      try {
        if (await this.processRecipient(r.id, brand!)) queued++;
      } catch (e) {
        await this.prisma.campNoticeRecipient.update({ where: { id: r.id }, data: { attempts: { increment: 1 }, lastError: (e as Error).message.slice(0, 500) } });
        this.logger.error(`Camp notice recipient ${r.id}: ${(e as Error).message}`);
      }
    }
    // A notice whose every recipient is queued (or withdrawn) is complete.
    for (const id of touched) {
      if (!(await this.pendingRecipients(id))) await this.prisma.campNotice.updateMany({ where: { id, queuedAt: null }, data: { queuedAt: new Date() } });
    }
    return queued;
  }

  /**
   * Queue ONE recipient's e-mails (and, for a person in the LMS, the notification) in one transaction. The claim
   * (queuedAt, conditional) is in the same transaction: a second run, on any instance, finds it claimed and does
   * nothing; a failure rolls everything of this recipient back. The unique index on (recipient, address, part) makes a
   * duplicate e-mail impossible even so. Returns false when there was nothing to do (already queued, or withdrawn).
   */
  private async processRecipient(recipientId: string, brand: Awaited<ReturnType<CampMailerService['brand']>>): Promise<boolean> {
    const r = await this.prisma.campNoticeRecipient.findUnique({
      where: { id: recipientId },
      include: { notice: { select: { id: true, invitationIds: true, message: true, createdById: true } } },
    });
    if (!r || r.queuedAt || r.withdrawnAt) return false;
    const n = r.notice;
    const rows = await this.prisma.campInvitation.findMany({
      where: { id: { in: n.invitationIds }, status: 'PUBLISHED', ...(r.kind === 'SCHOOL' && { schoolId: r.schoolId }) },
      include: { student: { select: { firstName: true, lastName: true } }, school: { select: { id: true, name: true, district: true } }, discipline: { select: { name: true } }, camp: true },
      orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
    });
    const line = (x: (typeof rows)[number], withSchool: boolean): SchoolStudentLine => ({
      name: personName(x.student), subject: subjectName(x.discipline.name), camp: x.camp.campName,
      status: RESPONSE_TEXT[x.response], ...(withSchool && x.school && { school: x.school.name }),
    });
    const camps = [...new Set(rows.map((x) => x.campId))];
    const base = { campId: camps.length === 1 ? camps[0] : null, noticeId: n.id, noticeRecipientId: r.id, createdById: n.createdById };
    const parts = letterParts(rows);
    const user = r.kind === 'USER' && r.userId
      ? await this.prisma.user.findUnique({ where: { id: r.userId }, select: { id: true, firstName: true, email: true, role: true } })
      : null;
    const schoolLetter = r.kind === 'SCHOOL' && rows.length
      ? await this.letters.schoolLetter({ name: rows[0].school!.name, district: rows[0].school!.district },
        rows.map((x) => ({ studentName: personName(x.student), olympiad: subjectName(x.discipline.name), camp: x.camp })))
      : null;
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.campNoticeRecipient.updateMany({ where: { id: r.id, queuedAt: null, withdrawnAt: null }, data: { queuedAt: new Date(), lastError: null } });
      if (!count) return false;
      if (r.kind === 'SCHOOL' && schoolLetter) {
        const name = rows[0].school!.name;
        for (const address of r.email.split(',').map((x) => x.trim()).filter(isUsableEmail)) {
          for (const [i, partRows] of parts.entries()) {
            const m = i === 0
              ? this.mailer.schoolInvitation({ schoolName: name, students: rows.map((x) => line(x, false)), deadline: schoolLetter.deadline, parts: parts.length })
              : this.mailer.schoolLettersPart({ schoolName: name, students: partRows.map((x) => line(x, false)), part: i + 1, parts: parts.length });
            const content = n.message && i === 0 ? { ...m.content, body: `${n.message}\n\n${m.content.body}` } : m.content;
            await this.mailer.queue(tx, brand, {
              ...base, kind: 'NOTICE', recipient: address, schoolId: r.schoolId, studentCount: rows.length, subject: m.subject, content, part: i + 1,
              attach: { ...(i === 0 && { schoolLetter }), invitationIds: partRows.map((x) => x.id) },
            });
          }
        }
        return true;
      }
      const students = rows.map((x) => line(x, true));
      const toPerson = async (address: string, recipientUserId: string | null, firstName: string | null, lmsLink: string | null) => {
        for (const [i, partRows] of parts.entries()) {
          const m = this.mailer.notice({ firstName, students, message: n.message, lmsLink, part: i + 1, parts: parts.length, partStudents: partRows.map((x) => line(x, true)) });
          await this.mailer.queue(tx, brand, {
            ...base, kind: 'NOTICE', recipient: address, recipientId: recipientUserId, studentCount: rows.length, subject: m.subject, content: m.content, part: i + 1,
            attach: { invitationIds: partRows.map((x) => x.id) },
          });
        }
      };
      if (r.kind === 'USER' && user) {
        await tx.notification.create({
          data: {
            userId: user.id, category: 'RESULTS', type: CAMP_NOTICE_NOTIFICATION,
            title: `Camp invitations shared with you (${rows.length} student${rows.length === 1 ? '' : 's'})`,
            body: 'The Rwanda Olympiad Foundation shared the students invited to the December camp, with their letters.',
            data: { noticeId: n.id, recipientId: r.id }, link: sharedPageFor(user.role),
          },
        });
        if (isUsableEmail(user.email)) await toPerson(user.email!.toLowerCase(), user.id, user.firstName, `${this.letters.appUrl()}${sharedPageFor(user.role)}`);
      }
      if (r.kind === 'EMAIL') await toPerson(r.email, null, null, null);
      return true;
    }, { timeout: 60_000 });
  }

  /** The notices sent (newest first) — of one camp: every notice covering it — with each recipient and its delivery. */
  async notices(q: { campId?: string }) {
    const notices = await this.prisma.campNotice.findMany({
      where: q.campId ? { camps: { some: { campId: q.campId } } } : {},
      include: { camps: { select: { campId: true } }, recipients: true, emails: { select: { recipient: true, schoolId: true, deliveryId: true, noticeRecipientId: true } } },
      orderBy: { createdAt: 'desc' }, take: 100,
    });
    const deliveries = await this.prisma.emailDelivery.findMany({
      where: { id: { in: notices.flatMap((n) => n.emails.map((e) => e.deliveryId)) } }, select: { id: true, status: true },
    });
    const status = new Map(deliveries.map((d) => [d.id, d.status]));
    const people = new Map((await this.prisma.user.findMany({
      where: { id: { in: [...new Set(notices.map((n) => n.createdById).filter((x): x is string => !!x))] } }, select: { id: true, firstName: true, lastName: true },
    })).map((u) => [u.id, personName(u)]));
    return notices.map((n) => ({
      id: n.id, campIds: n.camps.map((c) => c.campId).sort(), createdAt: n.createdAt, createdBy: n.createdById ? people.get(n.createdById) ?? null : null,
      students: n.invitationIds.length, message: n.message, queued: !!n.queuedAt,
      recipients: n.recipients.map((r) => {
        const mine = n.emails.filter((e) => (e.noticeRecipientId ? e.noticeRecipientId === r.id
          : r.kind === 'SCHOOL' ? e.schoolId === r.schoolId : e.recipient === r.email.toLowerCase() && !e.schoolId));
        const states = mine.map((e) => status.get(e.deliveryId) ?? 'PENDING');
        const waiting = !r.queuedAt && !r.withdrawnAt;
        return {
          id: r.id, kind: r.kind, label: r.label, email: r.email, withdrawnAt: r.withdrawnAt,
          delivery: waiting ? (r.attempts >= MAX_NOTICE_ATTEMPTS ? 'FAILED' : 'PENDING')
            : !states.length ? 'NONE' : states.includes('FAILED') ? 'FAILED' : states.every((s) => s === 'SENT') ? 'SENT' : 'PENDING',
        };
      }),
    }));
  }

  /** Withdraw what a notice shared with an LMS user (their page stops showing it; e-mails already sent stay sent). */
  async withdraw(recipientId: string, caller: CallerCtx) {
    const r = await this.prisma.campNoticeRecipient.findUnique({ where: { id: recipientId } });
    if (!r) throw new NotFoundException('Recipient not found.');
    if (r.withdrawnAt) return { withdrawn: true };
    await this.prisma.$transaction(async (tx) => {
      await tx.campNoticeRecipient.update({ where: { id: r.id }, data: { withdrawnAt: new Date(), withdrawnById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_NOTICE_WITHDRAWN', entity: 'CampNotice', entityId: r.noticeId, metadata: { recipientId: r.id, kind: r.kind } }, tx);
    });
    return { withdrawn: true };
  }

  // ── What was shared with me ─────────────────────────────────────────────────────────────────────────────────────

  private async sharedIds(userId: string): Promise<{ ids: Set<string>; notices: { id: string; createdAt: Date; message: string | null; invitationIds: string[] }[] }> {
    const rows = await this.prisma.campNoticeRecipient.findMany({
      where: { userId, kind: 'USER', withdrawnAt: null },
      select: { notice: { select: { id: true, createdAt: true, message: true, invitationIds: true } } },
      orderBy: { notice: { createdAt: 'desc' } },
    });
    const notices = rows.map((r) => r.notice);
    return { ids: new Set(notices.flatMap((n) => n.invitationIds)), notices };
  }

  /** The students shared with the signed-in user (notices not withdrawn): name, school, Olympiad, camp and answer. */
  async mine(user: AuthUser) {
    const { ids, notices } = await this.sharedIds(user.id);
    if (!ids.size) return { notices: [], invitations: [] };
    const rows = await this.prisma.campInvitation.findMany({
      where: { id: { in: [...ids] }, status: 'PUBLISHED' },
      include: { student: { select: { firstName: true, lastName: true } }, school: { select: { name: true, district: true } }, discipline: { select: { name: true } }, camp: { select: { campName: true, campDates: true, venue: true } } },
      orderBy: [{ school: { name: 'asc' } }, { student: { lastName: 'asc' } }],
    });
    return {
      notices: notices.map((n) => ({ id: n.id, createdAt: n.createdAt, message: n.message, students: n.invitationIds.length })),
      invitations: rows.map((r) => ({
        id: r.id, studentName: personName(r.student), schoolName: r.school?.name ?? null, district: r.school?.district ?? null,
        subject: subjectName(r.discipline.name), campName: r.camp.campName, campDates: r.camp.campDates, venue: r.camp.venue,
        response: r.response, respondedAt: r.respondedAt,
      })),
    };
  }

  /** A shared student's letter (only while a notice to this user, not withdrawn, includes them). */
  async minePdf(user: AuthUser, invitationId: string) {
    const { ids } = await this.sharedIds(user.id);
    const l = ids.has(invitationId) ? await this.letters.sentLetter(invitationId) : null;
    if (!l) throw new NotFoundException('Letter not found.');
    return l;
  }

  // ── Letters in bulk and the school letter ───────────────────────────────────────────────────────────────────────

  /** The chosen invitations' letters as one ZIP (the sent letter, or the current draft before publication). */
  async lettersZip(invitationIds: string[]) {
    const ids = [...new Set(invitationIds)];
    if (!ids.length) throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_CHOSEN', 'Choose the students.');
    if (ids.length > MAX_ZIP_LETTERS) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY', `At most ${MAX_ZIP_LETTERS} letters per download.`);
    const rows = await this.prisma.campInvitation.findMany({ where: { id: { in: ids } }, select: { id: true, student: { select: { firstName: true, lastName: true } }, camp: { select: { campName: true } } } });
    const files: { name: string; data: Uint8Array }[] = [];
    for (const r of rows) {
      const { pdf } = await this.invitations.letterPdf(r.id);
      files.push({ name: letterFileName(personName(r.student), r.camp.campName), data: pdf });
    }
    return zip(files);
  }

  /** A school's letter about its sent invitations (of a camp, or of every camp): the preview of what a school receives. */
  async schoolLetterPdf(schoolId: string, campId?: string) {
    const rows = await this.prisma.campInvitation.findMany({
      where: { schoolId, status: 'PUBLISHED', ...(campId && { campId }) },
      include: { student: { select: { firstName: true, lastName: true } }, school: { select: { name: true, district: true } }, discipline: { select: { name: true } }, camp: true },
    });
    if (!rows.length) throw new NotFoundException('This school has no sent invitation.');
    const d = await this.letters.schoolLetter({ name: rows[0].school!.name, district: rows[0].school!.district },
      rows.map((r) => ({ studentName: personName(r.student), olympiad: subjectName(r.discipline.name), camp: r.camp })));
    return { pdf: await this.letters.schoolPdf(d), fileName: this.letters.schoolFileName(d.school.name) };
  }
}

