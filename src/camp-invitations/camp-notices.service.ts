/**
 * Camp notices (owner 2026-12-11, "Sharing and Access Control"): whenever they choose, the administrator tells chosen
 * people about sent invitations:
 *
 *  - schools: each school's addresses receive ITS OWN students only, with the school's letter (it thanks the school and
 *    lists the students, their Olympiad and camp) attached;
 *  - LMS users (Teachers, Coaches, Head Coaches, ROF Staff, Administrators): an e-mail with the students' letters
 *    attached, an in-app notification, and the students on a signed-in page until the notice is withdrawn;
 *  - any typed e-mail address: the e-mail with the letters attached (no LMS access).
 *
 * Nothing is shared automatically: only the invitations chosen, only to the recipients chosen. Every notice and every
 * withdrawal is audited. E-mails go through the outbox; the letters are made when each e-mail is sent.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser, CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import type { Role } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isUsableEmail, subjectName } from './camp-invitations.rules.js';
import { CampInvitationsService } from './camp-invitations.service.js';
import { CampLettersService, MAX_ATTACHED_LETTERS, letterFileName } from './camp-letters.service.js';
import { CampMailerService, type SchoolStudentLine } from './camp-mailer.service.js';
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
}

@Injectable()
export class CampNoticesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly letters: CampLettersService,
    private readonly mailer: CampMailerService,
    private readonly invitations: CampInvitationsService,
  ) {}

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

  async notify(input: NotifyInput, caller: CallerCtx) {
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
    const schoolTargets: { schoolId: string; name: string; district: string | null; to: string[]; rows: typeof rows }[] = [];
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
        schoolTargets.push({ schoolId, name: list[0].school!.name, district: list[0].school!.district, to, rows: list });
      }
    }
    const line = (r: (typeof rows)[number], withSchool: boolean): SchoolStudentLine => ({
      name: personName(r.student), subject: subjectName(r.discipline.name), camp: r.camp.campName,
      status: RESPONSE_TEXT[r.response], ...(withSchool && r.school && { school: r.school.name }),
    });
    const campIds = [...new Set(rows.map((r) => r.campId))];
    const invitationIds = rows.map((r) => r.id);
    const attachIds = invitationIds.length <= MAX_ATTACHED_LETTERS ? invitationIds : [];
    const schoolLetters = new Map<string, Awaited<ReturnType<CampLettersService['schoolLetter']>>>();
    for (const t of schoolTargets) {
      schoolLetters.set(t.schoolId, await this.letters.schoolLetter({ name: t.name, district: t.district },
        t.rows.map((r) => ({ studentName: personName(r.student), olympiad: subjectName(r.discipline.name), camp: r.camp }))));
    }
    const brand = await this.mailer.brand();

    const notice = await this.prisma.$transaction(async (tx) => {
      const n = await tx.campNotice.create({
        data: { campId: campIds.length === 1 ? campIds[0] : null, invitationIds, message, createdById: caller.id },
      });
      const base = { campId: n.campId, noticeId: n.id, createdById: caller.id };
      for (const t of schoolTargets) {
        await tx.campNoticeRecipient.create({ data: { noticeId: n.id, kind: 'SCHOOL', schoolId: t.schoolId, email: t.to.join(', '), label: t.name } });
        const deadline = schoolLetters.get(t.schoolId)!.deadline;
        const m = this.mailer.schoolInvitation({ schoolName: t.name, students: t.rows.map((r) => line(r, false)), deadline });
        const body = message ? { ...m.content, body: `${message}\n\n${m.content.body}` } : m.content;
        for (const recipient of t.to) {
          await this.mailer.queue(tx, brand, {
            ...base, kind: 'NOTICE', recipient, schoolId: t.schoolId, studentCount: t.rows.length, subject: m.subject, content: body,
            attach: { schoolLetter: schoolLetters.get(t.schoolId)! },
          });
        }
      }
      const students = rows.map((r) => line(r, true));
      for (const u of users) {
        await tx.campNoticeRecipient.create({ data: { noticeId: n.id, kind: 'USER', userId: u.id, email: u.email ?? '', label: personName(u) } });
        await tx.notification.create({
          data: {
            userId: u.id, category: 'RESULTS', type: CAMP_NOTICE_NOTIFICATION,
            title: `Camp invitations shared with you (${rows.length} student${rows.length === 1 ? '' : 's'})`,
            body: 'The Rwanda Olympiad Foundation shared the students invited to the December camp, with their letters.',
            data: { noticeId: n.id }, link: sharedPageFor(u.role),
          },
        });
        if (isUsableEmail(u.email)) {
          const m = this.mailer.notice({ firstName: u.firstName, students, message, lmsLink: `${this.letters.appUrl()}${sharedPageFor(u.role)}`, attached: attachIds.length > 0 });
          await this.mailer.queue(tx, brand, {
            ...base, kind: 'NOTICE', recipient: u.email!.toLowerCase(), recipientId: u.id, studentCount: rows.length, subject: m.subject, content: m.content,
            attach: { invitationIds: attachIds },
          });
        }
      }
      for (const e of emails) {
        await tx.campNoticeRecipient.create({ data: { noticeId: n.id, kind: 'EMAIL', email: e, label: e } });
        const m = this.mailer.notice({ students, message, lmsLink: null, attached: attachIds.length > 0 });
        await this.mailer.queue(tx, brand, {
          ...base, kind: 'NOTICE', recipient: e, studentCount: rows.length, subject: m.subject, content: m.content, attach: { invitationIds: attachIds },
        });
      }
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'CAMP_NOTICE_SENT', entity: 'CampNotice', entityId: n.id,
        metadata: { invitations: rows.length, camps: campIds, schools: schoolTargets.length, users: users.map((u) => u.id), emails: emails.length, schoolsWithoutAddress: schoolsWithoutAddress.length },
      }, tx);
      return n;
    }, { timeout: 60_000 });
    return {
      noticeId: notice.id, students: rows.length, schools: schoolTargets.length, schoolsWithoutAddress,
      users: users.length, emails: emails.length, lettersAttached: attachIds.length > 0,
    };
  }

  /** The notices sent (newest first), with each recipient and the delivery of its e-mails. */
  async notices(q: { campId?: string }) {
    const notices = await this.prisma.campNotice.findMany({
      where: q.campId ? { OR: [{ campId: q.campId }, { emails: { some: { campId: q.campId } } }] } : {},
      include: { recipients: true, emails: { select: { recipient: true, schoolId: true, deliveryId: true } } },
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
      id: n.id, campId: n.campId, createdAt: n.createdAt, createdBy: n.createdById ? people.get(n.createdById) ?? null : null,
      students: n.invitationIds.length, message: n.message,
      recipients: n.recipients.map((r) => {
        const mine = n.emails.filter((e) => (r.kind === 'SCHOOL' ? e.schoolId === r.schoolId : e.recipient === r.email.toLowerCase() && !e.schoolId));
        const states = mine.map((e) => status.get(e.deliveryId) ?? 'PENDING');
        return {
          id: r.id, kind: r.kind, label: r.label, email: r.email, withdrawnAt: r.withdrawnAt,
          delivery: !states.length ? 'NONE' : states.includes('FAILED') ? 'FAILED' : states.every((s) => s === 'SENT') ? 'SENT' : 'PENDING',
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

