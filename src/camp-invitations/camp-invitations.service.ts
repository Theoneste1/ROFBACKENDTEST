/**
 * Olympiad Camp Invitations (owner 2026-12-06).
 *
 *  - campInvitations.manage (the Super Admin; granted to chosen Administrators): the official template, the
 *    letterhead, each subject's camp details, and who may send (grants of campInvitations.send, as ordinary
 *    individual overrides — the one exception to "overrides are Super Admin only", for this permission alone).
 *  - campInvitations.send (the Super Admin; granted to chosen Administrators, ROF Staff and Head Coaches): preview and
 *    send to the students selected for a subject's camp, follow deliveries and answers, retry, resend.
 *  - Nothing is ever sent automatically: a person previews and presses Send. One invitation per student per subject's
 *    camp and year (the database refuses a second); retry re-queues only failed e-mails.
 *  - The e-mail goes to the student, and a copy to the school's active PRIMARY coordinator(s) when there are any. Both
 *    go through the existing e-mail outbox (EmailDelivery), so delivery, failures and retries work as for every e-mail.
 *  - The student answers with a private link (no sign-in). "I will attend" sets THAT paper's camp selection to
 *    CONFIRMED (only from SELECTED; through the camp selection service: locked, versioned, audited, sheets refreshed);
 *    a later "I will not attend" puts back the SELECTED this invitation had changed. Other papers, subjects and camps
 *    are never touched.
 *  - Personal data: e-mail addresses and phone numbers are never written to the audit log.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { loadEmailBrand } from '../email/email-brand.js';
import { renderEmail, type EmailBrand } from '../email/templates.js';
import { CampSelectionService } from '../google-workspace/camp-selection.service.js';
import { PermissionOverridesService } from '../permission-overrides/permission-overrides.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  DEFAULT_BODY, DEFAULT_SUBJECT, NO_COORDINATOR, PLACEHOLDERS, blocksToText, fill, fillBlocks, formatLetterDate, hashToken,
  isTokenShape, isUsableEmail, newToken, parseBody, referenceNumber, responseProblems, subjectName, templateProblems,
  type LetterValues, type ResponseInput,
} from './camp-invitations.rules.js';
import { DEFAULT_LETTERHEAD_PDF_BASE64 } from './default-letterhead.js';
import { DEFAULT_SIGNATURE_PNG_BASE64 } from './default-signature.js';
import { LetterheadError, checkLetterhead, letterPdf } from './letter-pdf.js';

const TEMPLATE_ID = 'default';
const SEND_PERMISSION = 'campInvitations.send';
const MAX_LETTERHEAD_BYTES = 2 * 1024 * 1024;
const MAX_SEND = 200;
const LINK_PLACEHOLDER = '[personal confirmation link]';
/** The student's portal page with their invitations (frontend route). */
const STUDENT_PAGE = '/student/camp-invitations';
/** The in-app notification a student receives with each invitation (and each resend). */
export const CAMP_INVITATION_NOTIFICATION = 'camp.invitation.sent';

/** The filters of the list of students to tick (owner 2026-12-10: every active student, with filters). */
export interface CandidateQuery {
  campId: string; disciplineId?: string; search?: string; schoolId?: string; district?: string; divisionId?: string; gradeLevel?: string;
  gender?: string; selected?: 'yes' | 'no'; invited?: 'yes' | 'no'; page?: number; limit?: number;
}

export interface CampInput {
  year: number; campName: string; campDates: string; venue: string; reportingDate: string; reportingTime: string;
  confirmationDeadline: string; referencePrefix?: string;
}

type Coordinator = { name: string; email: string | null };
/** One copy of a student's invitation: to a school Olympiad coordinator, or to the school's own e-mail address. */
type Copy = { name: string; email: string; kind: 'COORDINATOR' | 'SCHOOL' };

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();

@Injectable()
export class CampInvitationsService {
  private defaultLetterhead: Uint8Array | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
    private readonly campSelection: CampSelectionService,
    private readonly overrides: PermissionOverridesService,
  ) {}

  // ── Template and letterhead (campInvitations.manage) ───────────────────────────────────────────────────────────

  private async templateRow() {
    return this.prisma.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID } });
  }

  /** The template in use: the saved one, else the built-in default. */
  private async currentTemplate(): Promise<{ subject: string; body: string }> {
    const row = await this.templateRow();
    return row ? { subject: row.subject, body: row.body } : { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY };
  }

  private async letterheadBytes(): Promise<Uint8Array> {
    const row = await this.prisma.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID }, select: { letterheadPdf: true } });
    if (row?.letterheadPdf) return new Uint8Array(row.letterheadPdf);
    this.defaultLetterhead ??= new Uint8Array(Buffer.from(DEFAULT_LETTERHEAD_PDF_BASE64, 'base64'));
    return this.defaultLetterhead;
  }

  private signature: Uint8Array | null = null;

  /** The signature drawn where the template has a line with only {{signature}} (default-signature.ts). */
  private signatureBytes(): Uint8Array {
    this.signature ??= new Uint8Array(Buffer.from(DEFAULT_SIGNATURE_PNG_BASE64, 'base64'));
    return this.signature;
  }

  async template() {
    const row = await this.templateRow();
    const people = await this.names([row?.createdById, row?.updatedById, row?.letterheadUpdatedById]);
    return {
      subject: row?.subject ?? DEFAULT_SUBJECT,
      body: row?.body ?? DEFAULT_BODY,
      isDefault: !row || (row.subject === DEFAULT_SUBJECT && row.body === DEFAULT_BODY),
      defaultSubject: DEFAULT_SUBJECT,
      defaultBody: DEFAULT_BODY,
      placeholders: Object.entries(PLACEHOLDERS).map(([key, description]) => ({ key, description })),
      createdBy: row?.createdById ? people.get(row.createdById) ?? null : null,
      createdAt: row?.createdAt ?? null,
      updatedBy: row?.updatedById ? people.get(row.updatedById) ?? null : null,
      updatedAt: row?.updatedAt ?? null,
      letterhead: {
        isDefault: !row?.letterheadPdf,
        name: row?.letterheadPdf ? row.letterheadName : 'ROF Letterhead.pdf (official)',
        updatedAt: row?.letterheadUpdatedAt ?? null,
        updatedBy: row?.letterheadUpdatedById ? people.get(row.letterheadUpdatedById) ?? null : null,
      },
    };
  }

  async saveTemplate(subject: string, body: string, caller: CallerCtx) {
    const p = templateProblems(subject, body);
    if (p.empty || p.tooLong || p.unknown.length || p.missing.length) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP_TEMPLATE', this.templateMessage(p), p);
    }
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID }, select: { subject: true, body: true } });
      await tx.campInvitationTemplate.upsert({
        where: { id: TEMPLATE_ID },
        create: { id: TEMPLATE_ID, subject, body, createdById: caller.id, updatedById: caller.id },
        update: { subject, body, updatedById: caller.id },
      });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'CAMP_TEMPLATE_UPDATED', entity: 'CampInvitationTemplate', entityId: TEMPLATE_ID,
        metadata: { subjectChanged: (before?.subject ?? DEFAULT_SUBJECT) !== subject, bodyChanged: (before?.body ?? DEFAULT_BODY) !== body },
      }, tx);
    });
    return this.template();
  }

  /** The template text back to the built-in default (the letterhead is kept). */
  async restoreTemplate(caller: CallerCtx) {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID }, select: { subject: true, body: true } });
      if (!row || (row.subject === DEFAULT_SUBJECT && row.body === DEFAULT_BODY)) return;
      await tx.campInvitationTemplate.update({ where: { id: TEMPLATE_ID }, data: { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY, updatedById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_TEMPLATE_RESTORED', entity: 'CampInvitationTemplate', entityId: TEMPLATE_ID, metadata: {} }, tx);
    });
    return this.template();
  }

  async replaceLetterhead(file: Buffer, fileName: string, caller: CallerCtx) {
    const bytes = Buffer.from(file);
    if (!bytes.length || bytes.length > MAX_LETTERHEAD_BYTES) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_LETTERHEAD', 'Upload a one-page PDF of at most 2 MB.');
    }
    try {
      await checkLetterhead(bytes);
    } catch (e) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_LETTERHEAD', e instanceof LetterheadError ? e.message : 'This file cannot be used as a letterhead.');
    }
    const name = fileName.replace(/[^\w .()-]/g, '').slice(0, 120) || 'letterhead.pdf';
    await this.prisma.$transaction(async (tx) => {
      await tx.campInvitationTemplate.upsert({
        where: { id: TEMPLATE_ID },
        create: { id: TEMPLATE_ID, subject: DEFAULT_SUBJECT, body: DEFAULT_BODY, createdById: caller.id, updatedById: caller.id, letterheadPdf: bytes, letterheadName: name, letterheadUpdatedAt: new Date(), letterheadUpdatedById: caller.id },
        update: { letterheadPdf: bytes, letterheadName: name, letterheadUpdatedAt: new Date(), letterheadUpdatedById: caller.id },
      });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_LETTERHEAD_REPLACED', entity: 'CampInvitationTemplate', entityId: TEMPLATE_ID, metadata: { fileName: name, bytes: bytes.length } }, tx);
    });
    return this.template();
  }

  async restoreLetterhead(caller: CallerCtx) {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID }, select: { letterheadPdf: true } });
      if (!row?.letterheadPdf) return;
      await tx.campInvitationTemplate.update({ where: { id: TEMPLATE_ID }, data: { letterheadPdf: null, letterheadName: null, letterheadUpdatedAt: new Date(), letterheadUpdatedById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_LETTERHEAD_RESTORED', entity: 'CampInvitationTemplate', entityId: TEMPLATE_ID, metadata: {} }, tx);
    });
    return this.template();
  }

  async letterheadPdf(): Promise<Uint8Array> {
    return this.letterheadBytes();
  }

  /** A sample letter of the CURRENT template (or of a draft, before saving) for one camp and subject, with sample values. */
  async templatePreviewPdf(input: { campId?: string; disciplineId?: string }, draft?: { subject?: string; body?: string }) {
    const t = await this.currentTemplate();
    const body = draft?.body ?? t.body;
    const discipline = input.disciplineId ? await this.prisma.discipline.findUnique({ where: { id: input.disciplineId } }) : await this.prisma.discipline.findFirst({ orderBy: { name: 'asc' } });
    const camp = input.campId ? await this.prisma.camp.findUnique({ where: { id: input.campId } }) : await this.prisma.camp.findFirst({ orderBy: { createdAt: 'desc' } });
    const values = this.valuesFor({
      student: { firstName: 'Aline', lastName: 'Uwase (sample)' }, schoolName: 'Sample Secondary School', schoolDistrict: 'Gasabo', subject: subjectName(discipline?.name ?? 'Mathematics'),
      coordinators: [{ name: 'Jean Habimana (sample)', email: null }], camp, reference: referenceNumber(camp?.referencePrefix ?? 'ROF/CAMP', camp?.year ?? new Date().getFullYear(), discipline?.code ?? 'MATH', 1), date: new Date(),
    });
    return letterPdf(await this.letterheadBytes(), fillBlocks(parseBody(body), { ...values, confirmation_link: this.link('sample-link') }), { title: 'Camp invitation (sample)' }, this.signatureBytes());
  }

  private templateMessage(p: ReturnType<typeof templateProblems>): string {
    if (p.empty) return 'The subject and the letter cannot be empty.';
    if (p.tooLong) return 'The subject (200 characters) or the letter (20,000 characters) is too long.';
    if (p.unknown.length) return `Unknown placeholder${p.unknown.length > 1 ? 's' : ''}: ${p.unknown.map((x) => `{{${x}}}`).join(', ')}.`;
    return `The template must contain ${p.missing.join(' and ')}.`;
  }

  // ── Camps (campInvitations.manage; listed for senders too) ─────────────────────────────────────────────────────

  /** Every camp, newest first, with how many campers were invited and answered. */
  async camps() {
    const camps = await this.prisma.camp.findMany({ orderBy: [{ year: 'desc' }, { createdAt: 'desc' }] });
    const counts = await this.prisma.campInvitation.groupBy({ by: ['campId', 'response'], _count: { _all: true } });
    return camps.map((c) => {
      const mine = counts.filter((x) => x.campId === c.id);
      const n = (r?: string) => mine.filter((x) => !r || x.response === r).reduce((s, x) => s + x._count._all, 0);
      return { ...c, open: c.confirmationDeadline.getTime() > Date.now(), invited: n(), attending: n('ATTENDING'), declined: n('DECLINED') };
    });
  }

  private campData(input: CampInput, caller: CallerCtx) {
    const deadline = new Date(input.confirmationDeadline);
    if (Number.isNaN(deadline.getTime())) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP', 'The confirmation deadline is not a valid date.');
    const data = {
      year: input.year, campName: input.campName.trim(), campDates: input.campDates.trim(), venue: input.venue.trim(),
      reportingDate: input.reportingDate.trim(), reportingTime: input.reportingTime.trim(), confirmationDeadline: deadline,
      referencePrefix: (input.referencePrefix?.trim() || 'ROF/CAMP').replace(/\/+$/, ''), updatedById: caller.id,
    };
    if (Object.entries(data).some(([k, v]) => typeof v === 'string' && k !== 'updatedById' && !v)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP', 'Fill in every camp detail.');
    }
    return data;
  }

  async createCamp(input: CampInput, caller: CallerCtx) {
    const data = this.campData(input, caller);
    return this.prisma.$transaction(async (tx) => {
      const camp = await tx.camp.create({ data: { ...data, createdById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_DETAILS_UPDATED', entity: 'Camp', entityId: camp.id, metadata: { created: true, campName: camp.campName, year: camp.year } }, tx);
      return camp;
    });
  }

  /** Change a camp's details: the letters sent before keep what they said; new letters and resends use the new details. */
  async saveCamp(campId: string, input: CampInput, caller: CallerCtx) {
    const data = this.campData(input, caller);
    if (!(await this.prisma.camp.findUnique({ where: { id: campId }, select: { id: true } }))) throw new NotFoundException('Camp not found.');
    return this.prisma.$transaction(async (tx) => {
      const camp = await tx.camp.update({ where: { id: campId }, data });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_DETAILS_UPDATED', entity: 'Camp', entityId: camp.id, metadata: { campName: camp.campName, year: camp.year } }, tx);
      return camp;
    });
  }

  /** Delete a camp nobody was invited to (a camp with invitations is kept: its letters and answers are records). */
  async deleteCamp(campId: string, caller: CallerCtx) {
    const camp = await this.prisma.camp.findUnique({ where: { id: campId }, select: { id: true, campName: true, _count: { select: { invitations: true } } } });
    if (!camp) throw new NotFoundException('Camp not found.');
    if (camp._count.invitations > 0) throw new AppError(HttpStatus.CONFLICT, 'CAMP_HAS_INVITATIONS', 'Students were invited to this camp: it cannot be deleted.');
    await this.prisma.$transaction(async (tx) => {
      await tx.camp.delete({ where: { id: campId } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_DETAILS_UPDATED', entity: 'Camp', entityId: campId, metadata: { deleted: true, campName: camp.campName } }, tx);
    });
    return { deleted: true };
  }

  // ── Who may send (campInvitations.manage) ──────────────────────────────────────────────────────────────────────

  async senders() {
    const now = new Date();
    const rows = await this.prisma.userPermissionOverride.findMany({
      where: { permission: SEND_PERMISSION, effect: 'GRANT', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { id: true, reason: true, expiresAt: true, createdAt: true, user: { select: { id: true, firstName: true, lastName: true, username: true, role: true } }, createdBy: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({ overrideId: r.id, user: r.user, reason: r.reason, expiresAt: r.expiresAt, grantedAt: r.createdAt, grantedBy: r.createdBy ? personName(r.createdBy) : null }));
  }

  /** Grant campInvitations.send to one person (an ordinary individual override: audited, can expire, revocable). */
  async grantSender(userId: string, reason: string, expiresAt: string | undefined, caller: CallerCtx) {
    await this.overrides.create(userId, { permission: SEND_PERMISSION, effect: 'GRANT', reason, ...(expiresAt && { expiresAt }) } as never, caller);
    return this.senders();
  }

  /** Revoke one sending access (the override service records who revoked it and when). */
  async revokeSender(overrideId: string, caller: CallerCtx) {
    const o = await this.prisma.userPermissionOverride.findFirst({ where: { id: overrideId, permission: SEND_PERMISSION, effect: 'GRANT' }, select: { userId: true } });
    if (!o) throw new NotFoundException('This sending access does not exist.');
    await this.overrides.revoke(o.userId, overrideId, caller);
    return this.senders();
  }

  // ── Choosing the campers and sending (campInvitations.send) ────────────────────────────────────────────────────

  /** What a sender chooses from: the camps and the subjects. */
  async options() {
    const [camps, subjects] = await Promise.all([
      this.camps(),
      this.prisma.discipline.findMany({ orderBy: { name: 'asc' }, select: { id: true, code: true, name: true } }),
    ]);
    return { camps, subjects: subjects.map((d) => ({ ...d, subject: subjectName(d.name) })) };
  }

  private async requireCamp(campId: string) {
    const camp = await this.prisma.camp.findUnique({ where: { id: campId } });
    if (!camp) throw new NotFoundException('Camp not found.');
    return camp;
  }

  private async requireSubject(disciplineId: string) {
    const discipline = await this.prisma.discipline.findUnique({ where: { id: disciplineId } });
    if (!discipline) throw new NotFoundException('Subject not found.');
    return discipline;
  }

  /**
   * Every active student (owner 2026-12-10: "all, with filters"), a page at a time, for ticking: their school and level,
   * whether they can be reached, their paper selection in the chosen subject, and their invitation to this camp.
   */
  async candidates(q: CandidateQuery) {
    const camp = await this.requireCamp(q.campId);
    if (q.disciplineId) await this.requireSubject(q.disciplineId);
    const selectedPaper: Prisma.TestSubmissionListRelationFilter = {
      some: { campSelection: { status: { in: ['SELECTED', 'CONFIRMED'] } }, ...(q.disciplineId && { test: { disciplineId: q.disciplineId } }) },
    };
    const search = q.search?.trim();
    const where: Prisma.UserWhereInput = {
      role: 'STUDENT', isActive: true,
      ...(q.schoolId && { schoolId: q.schoolId }),
      ...(q.district && { school: { district: { equals: q.district, mode: 'insensitive' } } }),
      ...(q.divisionId && { divisionId: q.divisionId }),
      ...(q.gradeLevel && { gradeLevel: q.gradeLevel as Prisma.EnumGradeLevelNullableFilter['equals'] }),
      ...(q.gender && { gender: q.gender as Prisma.EnumGenderNullableFilter['equals'] }),
      ...(q.selected === 'yes' && { testSubmissions: selectedPaper }),
      ...(q.selected === 'no' && { NOT: { testSubmissions: selectedPaper } }),
      ...(q.invited === 'yes' && { campInvitations: { some: { campId: camp.id } } }),
      ...(q.invited === 'no' && { campInvitations: { none: { campId: camp.id } } }),
      ...(search && {
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } }, { lastName: { contains: search, mode: 'insensitive' } },
          { username: { contains: search, mode: 'insensitive' } }, { school: { name: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 50));
    const [total, students] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
        select: {
          id: true, firstName: true, lastName: true, username: true, email: true, gender: true, gradeLevel: true,
          division: { select: { name: true } }, school: { select: { id: true, name: true, district: true } },
          testSubmissions: {
            where: { campSelection: { status: { in: ['SELECTED', 'CONFIRMED'] } } },
            select: { campSelection: { select: { status: true } }, test: { select: { title: true, disciplineId: true } } },
          },
        },
      }),
    ]);
    const ids = students.map((s) => s.id);
    const schoolIds = students.map((s) => s.school?.id).filter((x): x is string => !!x);
    const [coordinators, schoolEmails, invitations] = await Promise.all([
      this.coordinatorsBySchool(schoolIds), this.schoolEmailsBySchool(schoolIds),
      this.prisma.campInvitation.findMany({ where: { campId: camp.id, studentId: { in: ids } }, include: { discipline: { select: { name: true } } } }),
    ]);
    const invByStudent = new Map(invitations.map((i) => [i.studentId, i]));
    const statuses = await this.deliveryStatuses(invitations.flatMap((i) => [i.studentDeliveryId, ...i.teacherDeliveryIds]));
    return {
      camp: { ...camp, open: camp.confirmationDeadline.getTime() > Date.now() },
      page, limit, total,
      students: students.map((st) => {
        const papers = st.testSubmissions.filter((s) => !q.disciplineId || s.test.disciplineId === q.disciplineId);
        const inv = invByStudent.get(st.id);
        return {
          studentId: st.id, name: personName(st), username: st.username, gender: st.gender, gradeLevel: st.gradeLevel, level: st.division?.name ?? null,
          schoolName: st.school?.name ?? null, district: st.school?.district ?? null,
          hasEmail: isUsableEmail(st.email),
          coordinators: (st.school ? coordinators.get(st.school.id) ?? [] : []).map((c) => ({ name: c.name, hasEmail: isUsableEmail(c.email) })),
          schoolHasEmail: !!(st.school && schoolEmails.get(st.school.id)?.length),
          selectedPapers: papers.map((s) => ({ test: s.test.title, status: s.campSelection!.status })),
          invitation: inv ? { ...this.invitationSummary(inv, statuses), subject: subjectName(inv.discipline.name) } : null,
        };
      }),
    };
  }

  /** What one student's e-mail and letter would say, and who would receive it (nothing is sent). */
  async preview(campId: string, disciplineId: string, studentId: string) {
    const ctx = await this.letterContext(campId, disciplineId, studentId, LINK_PLACEHOLDER);
    return {
      subject: ctx.subject, emailText: ctx.emailText,
      to: ctx.studentEmail ? [ctx.studentEmail] : [],
      teacherCopies: ctx.copies.map((c) => ({ name: c.name, email: c.email, kind: c.kind })),
      warnings: ctx.warnings,
    };
  }

  async previewPdf(campId: string, disciplineId: string, studentId: string) {
    const ctx = await this.letterContext(campId, disciplineId, studentId, LINK_PLACEHOLDER);
    return letterPdf(await this.letterheadBytes(), ctx.blocks, { title: ctx.subject }, this.signatureBytes());
  }

  /** Everything needed for one student's letter, from the CURRENT template and camp details. */
  private async letterContext(campId: string, disciplineId: string, studentId: string, link: string) {
    const [camp, discipline] = await Promise.all([this.requireCamp(campId), this.requireSubject(disciplineId)]);
    const st = await this.prisma.user.findFirst({
      where: { id: studentId, role: 'STUDENT' },
      select: { id: true, firstName: true, lastName: true, email: true, isActive: true, school: { select: { id: true, name: true, district: true } } },
    });
    if (!st) throw new AppError(HttpStatus.NOT_FOUND, 'NOT_A_STUDENT', 'This person is not a student.');
    // The student's selected paper in this subject, when there is one: "I will attend" confirms it.
    const sel = await this.prisma.submissionCampSelection.findFirst({
      where: { status: { in: ['SELECTED', 'CONFIRMED'] }, submission: { studentId, test: { disciplineId } } },
      select: { submissionId: true }, orderBy: { createdAt: 'asc' },
    });
    const coordinators = st.school ? (await this.coordinatorsBySchool([st.school.id])).get(st.school.id) ?? [] : [];
    const t = await this.currentTemplate();
    const values = this.valuesFor({
      student: st, schoolName: st.school?.name ?? '', schoolDistrict: st.school?.district ?? '', subject: subjectName(discipline.name), coordinators, camp,
      reference: referenceNumber(camp.referencePrefix, camp.year, discipline.code, 0).replace(/0000$/, '(assigned when sent)'), date: new Date(),
    });
    const warnings: string[] = [];
    if (camp.confirmationDeadline.getTime() <= Date.now()) warnings.push('The confirmation deadline has passed: update the camp details first.');
    if (!isUsableEmail(st.email) || !st.isActive) warnings.push('This student has no usable e-mail address: the invitation cannot be sent.');
    // The copies: each coordinator, and the school's own address ("Cc: Head of School", owner 2026-12-10).
    const copies: Copy[] = coordinators.filter((c) => isUsableEmail(c.email)).map((c) => ({ name: c.name, email: c.email!, kind: 'COORDINATOR' as const }));
    if (st.school) {
      for (const email of (await this.schoolEmailsBySchool([st.school.id])).get(st.school.id) ?? []) {
        if (!copies.some((c) => c.email.toLowerCase() === email.toLowerCase())) copies.push({ name: `Head of ${st.school.name}`, email, kind: 'SCHOOL' });
      }
    }
    if (!copies.some((c) => c.kind === 'COORDINATOR')) {
      warnings.push(copies.length
        ? "The student's school has no active Olympiad coordinator (main teacher) with an e-mail address: the copy goes to the school's e-mail address only."
        : "The student's school has no active Olympiad coordinator (main teacher) and no school e-mail address: only the student will receive the invitation.");
    }
    const blocks = fillBlocks(parseBody(t.body), { ...values, confirmation_link: link });
    const subject = fill(t.subject, values);
    return {
      discipline, camp, submissionId: sel?.submissionId ?? null, student: st, coordinators, copies, template: t, values, warnings,
      studentEmail: isUsableEmail(st.email) && st.isActive ? st.email : null, subject, blocks, emailText: blocksToText(blocks),
    };
  }

  private valuesFor(a: {
    student: { firstName: string; lastName: string }; schoolName: string; schoolDistrict: string; subject: string; coordinators: Coordinator[];
    camp: { campName: string; campDates: string; venue: string; reportingDate: string; reportingTime: string; confirmationDeadline: Date } | null;
    reference: string; date: Date;
  }): Omit<LetterValues, 'confirmation_link'> {
    const missing = '(to be confirmed)';
    return {
      student_name: personName(a.student), student_first_name: a.student.firstName.trim(), school_name: a.schoolName || 'your school', school_district: a.schoolDistrict.trim(), signature: '', subject: a.subject,
      teacher_name: a.coordinators.length ? a.coordinators.map((c) => c.name).join(' and ') : NO_COORDINATOR,
      camp_name: a.camp?.campName ?? missing, camp_dates: a.camp?.campDates ?? missing, venue: a.camp?.venue ?? missing,
      reporting_date: a.camp?.reportingDate ?? missing, reporting_time: a.camp?.reportingTime ?? missing,
      confirmation_deadline: a.camp ? formatLetterDate(a.camp.confirmationDeadline) : missing,
      reference_number: a.reference, letter_date: formatLetterDate(a.date),
    };
  }

  /** Send to the ticked students, for this camp and subject: one invitation each per camp (never a second). */
  async send(campId: string, disciplineId: string, studentIds: string[], caller: CallerCtx) {
    const ids = [...new Set(studentIds)];
    if (!ids.length || ids.length > MAX_SEND) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SELECTION', `Choose between 1 and ${MAX_SEND} students.`);
    const camp = await this.requireCamp(campId);
    await this.requireSubject(disciplineId);
    if (camp.confirmationDeadline.getTime() <= Date.now()) throw new AppError(HttpStatus.CONFLICT, 'CAMP_NOT_READY', 'The confirmation deadline has passed: update the camp details before sending.');
    const sent: { studentId: string; invitationId: string; referenceNumber: string; teacherCopies: number }[] = [];
    const skipped: { studentId: string; reason: string }[] = [];
    for (const studentId of ids) {
      const existing = await this.prisma.campInvitation.findUnique({ where: { studentId_campId: { studentId, campId } }, select: { id: true } });
      if (existing) { skipped.push({ studentId, reason: 'ALREADY_INVITED' }); continue; }
      let ctx;
      try {
        ctx = await this.letterContext(campId, disciplineId, studentId, LINK_PLACEHOLDER);
      } catch (e) {
        if (e instanceof AppError && e.getStatus() === HttpStatus.NOT_FOUND) { skipped.push({ studentId, reason: 'NOT_A_STUDENT' }); continue; }
        throw e;
      }
      if (!ctx.studentEmail) { skipped.push({ studentId, reason: 'NO_EMAIL' }); continue; }
      try {
        sent.push(await this.createInvitation(ctx, caller));
      } catch (e) {
        // Only a real second invitation (a concurrent send) is "already invited"; any other refusal is an error.
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
          && await this.prisma.campInvitation.findUnique({ where: { studentId_campId: { studentId, campId } }, select: { id: true } })) {
          skipped.push({ studentId, reason: 'ALREADY_INVITED' }); continue;
        }
        throw e;
      }
    }
    return { sent, skipped };
  }

  private async createInvitation(ctx: Awaited<ReturnType<CampInvitationsService['letterContext']>>, caller: CallerCtx) {
    const camp = ctx.camp;
    const { token, hash } = newToken();
    // Read before the transaction: inside it, every query must use the transaction's own connection.
    const brand = await loadEmailBrand(this.settings, this.config);
    return this.prisma.$transaction(async (tx) => {
      // Reference numbers are unique across camps: one sequence per prefix and year (ROF/CAMP/2026/…), continued by
      // every camp that shares them, one sender at a time (a lock on the prefix and year), never reused.
      const base = `${camp.referencePrefix.replace(/\/+$/, '')}/${camp.year}/`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`camp-reference:${base}`})::bigint)`;
      const [{ last }] = await tx.$queryRaw<{ last: number | null }[]>`
        SELECT MAX(NULLIF(regexp_replace("referenceNumber", '^.*/', ''), '')::int) AS "last"
        FROM "CampInvitation" WHERE starts_with("referenceNumber", ${base}) AND regexp_replace("referenceNumber", '^.*/', '') ~ '^[0-9]+$'`;
      const sequence = Number(last ?? 0) + 1;
      const reference = referenceNumber(camp.referencePrefix, camp.year, ctx.discipline.code, sequence);
      const values = { ...ctx.values, reference_number: reference };
      const teacherEmails = ctx.copies.map((c) => c.email);
      const inv = await tx.campInvitation.create({
        data: {
          studentId: ctx.student.id, campId: camp.id, disciplineId: ctx.discipline.id, submissionId: ctx.submissionId, referenceNumber: reference, tokenHash: hash,
          templateSubject: ctx.template.subject, templateBody: ctx.template.body, values, studentEmail: ctx.studentEmail!, teacherEmails, teacherDeliveryIds: [], sentById: caller.id,
        },
      });
      const ids = await this.queueEmails(tx, brand, { ...values, confirmation_link: this.link(token) }, ctx.template, ctx.studentEmail!, ctx.student.id, ctx.copies);
      await tx.campInvitation.update({ where: { id: inv.id }, data: { studentDeliveryId: ids.student, teacherDeliveryIds: ids.teachers } });
      await this.notifyStudent(tx, ctx.student.id, inv.id, values);
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_SENT', entity: 'CampInvitation', entityId: inv.id,
        metadata: { studentId: ctx.student.id, campId: camp.id, subject: ctx.discipline.code, year: camp.year, referenceNumber: reference, teacherCopies: ids.teachers.length },
      }, tx);
      return { studentId: ctx.student.id, invitationId: inv.id, referenceNumber: reference, teacherCopies: ids.teachers.length };
    });
  }

  /**
   * The in-app notification (in the same transaction as the invitation): it opens the portal page, so the student finds
   * the letter and the confirmation form even without the e-mail. In-app only: the e-mail is the invitation itself.
   */
  private async notifyStudent(
    tx: Prisma.TransactionClient, studentId: string, invitationId: string,
    values: Pick<LetterValues, 'camp_name' | 'confirmation_deadline' | 'reference_number'>,
  ) {
    await tx.notification.create({
      data: {
        userId: studentId, category: 'RESULTS', type: CAMP_INVITATION_NOTIFICATION,
        title: `You are invited to the ${values.camp_name}`,
        body: `Congratulations! Open your invitation to read the official letter and confirm your attendance and arrival before ${values.confirmation_deadline}.`,
        data: { invitationId, referenceNumber: values.reference_number },
        link: STUDENT_PAGE,
      },
    });
  }

  /** Queue the student's e-mail and one copy per coordinator and per school address; returns the outbox row ids. */
  private async queueEmails(
    tx: Prisma.TransactionClient, brand: EmailBrand, values: LetterValues, template: { subject: string; body: string },
    studentEmail: string, studentId: string, copies: Copy[],
  ) {
    const subject = fill(template.subject, values).slice(0, 200);
    const letter = blocksToText(fillBlocks(parseBody(template.body), values));
    const note = 'Your personal link also shows the official letter with the ROF letterhead, which you can download as a PDF.';
    const action = { label: 'Confirm attendance', url: values.confirmation_link };
    const toStudent = renderEmail({
      firstName: values.student_first_name, heading: subject,
      body: `Please find below your official letter of selection. Kindly confirm your attendance before ${values.confirmation_deadline}. You can also find this invitation, the letter and the confirmation form at any time when you sign in to the ROF LMS: ${this.portalLink()}\n\n${letter}`,
      action, note,
    }, brand);
    const student = await tx.emailDelivery.create({ data: { recipientEmail: studentEmail, recipientId: studentId, subject, body: toStudent.text, html: toStudent.html }, select: { id: true } });
    const teachers: string[] = [];
    for (const c of copies) {
      const school = c.kind === 'SCHOOL';
      const copy = renderEmail({
        greeting: `Dear ${c.name},`, heading: `${school ? 'Copy for the Head of School' : 'Copy for the School Olympiad Coordinator'}: ${subject}`,
        body: school
          ? `${values.student_name} of ${values.school_name} has been selected for the ${values.camp_name}. The invitation below has been sent to the student. Please inform the student, share the letter with their parents or guardians, and help them confirm attendance and their expected arrival before ${values.confirmation_deadline}.\n\n${letter}`
          : `${values.student_name} of ${values.school_name} has been selected for the ${values.camp_name}. The invitation below has been sent to the student through you. Please inform the student, share the letter with their parents or guardians, and help them confirm attendance and their expected arrival before ${values.confirmation_deadline}.\n\n${letter}`,
        action: { label: "Open the student's confirmation page", url: values.confirmation_link },
        note: 'This copy contains the student\'s personal confirmation link. Please share it only with the student and their family.',
      }, brand);
      const row = await tx.emailDelivery.create({ data: { recipientEmail: c.email, subject: `Copy: ${subject}`.slice(0, 200), body: copy.text, html: copy.html }, select: { id: true } });
      teachers.push(row.id);
    }
    return { student: student.id, teachers };
  }

  /** The invitations of a camp, with each camper's subject, stream, deliveries and answer. */
  async invitations(campId: string) {
    const camp = await this.requireCamp(campId);
    const rows = await this.prisma.campInvitation.findMany({
      where: { campId },
      include: { student: { select: { firstName: true, lastName: true, gender: true, school: { select: { name: true, district: true } } } }, discipline: { select: { name: true } } },
      orderBy: { referenceNumber: 'asc' },
    });
    const statuses = await this.deliveryStatuses(rows.flatMap((i) => [i.studentDeliveryId, ...i.teacherDeliveryIds]));
    const senders = await this.names(rows.map((r) => r.sentById));
    return {
      camp: { id: camp.id, campName: camp.campName, year: camp.year },
      invitations: rows.map((r) => ({
        ...this.invitationSummary(r, statuses),
        studentName: personName(r.student), gender: r.student.gender, schoolName: r.student.school?.name ?? null, district: r.student.school?.district ?? null,
        subject: subjectName(r.discipline.name), stream: r.stream,
        sentBy: r.sentById ? senders.get(r.sentById) ?? null : null,
        arrivalDate: r.arrivalDate, arrivalTime: r.arrivalTime, contactPhone: r.contactPhone, guardianName: r.guardianName, guardianPhone: r.guardianPhone, notes: r.notes,
      })),
    };
  }

  async invitationsCsv(campId: string, caller: CallerCtx): Promise<string> {
    const { invitations, camp } = await this.invitations(campId);
    const head = ['Reference', 'Student', 'Gender', 'School', 'District', 'Subject', 'Stream', 'Sent', 'E-mail', 'Copies', 'Answer', 'Answered', 'Arrival date', 'Arrival time', 'Phone', 'Parent or guardian', 'Parent or guardian phone', 'Notes'];
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;   // never a formula in a spreadsheet
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = invitations.map((i) => [
      i.referenceNumber, i.studentName, i.gender, i.schoolName, i.district, i.subject, i.stream, i.sentAt.toISOString(), i.studentDelivery, i.teacherDeliveries.join(' '), i.response,
      i.respondedAt?.toISOString() ?? '', i.arrivalDate, i.arrivalTime, i.contactPhone, i.guardianName, i.guardianPhone, i.notes,
    ].map(cell).join(','));
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATIONS_EXPORTED', entity: 'Camp', entityId: campId, metadata: { campName: camp.campName, rows: invitations.length } });
    return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`;
  }

  /** The camper's stream (group) at the camp (owner 2026-12-10), set by the camp staff; empty clears it. */
  async setStream(id: string, stream: string | null | undefined, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, select: { id: true, stream: true, referenceNumber: true } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    const value = stream?.replace(/\p{Cc}/gu, ' ').trim().slice(0, 60) || null;
    await this.prisma.$transaction(async (tx) => {
      await tx.campInvitation.update({ where: { id }, data: { stream: value } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_UPDATED', entity: 'CampInvitation', entityId: id, metadata: { referenceNumber: inv.referenceNumber, stream: { from: inv.stream, to: value } } }, tx);
    });
    return { id, stream: value };
  }

  /** The letter of a sent invitation (its link is not stored, so the PDF shows a placeholder for it). */
  async invitationPdf(id: string) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    return letterPdf(await this.letterheadBytes(), fillBlocks(parseBody(inv.templateBody), { ...(inv.values as LetterValues), confirmation_link: LINK_PLACEHOLDER }), { title: fill(inv.templateSubject, inv.values as LetterValues) }, this.signatureBytes());
  }

  /** Re-queue this invitation's FAILED e-mails only (a sent one is never sent again). */
  async retry(id: string, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    const ids = [inv.studentDeliveryId, ...inv.teacherDeliveryIds].filter((x): x is string => !!x);
    const { count } = await this.prisma.emailDelivery.updateMany({
      where: { id: { in: ids }, status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), errorMessage: null, lockedAt: null },
    });
    if (count === 0) throw new AppError(HttpStatus.CONFLICT, 'NOTHING_TO_RETRY', 'None of this invitation\'s e-mails failed.');
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_RETRIED', entity: 'CampInvitation', entityId: id, metadata: { retried: count } });
    return { retried: count };
  }

  /**
   * Send this invitation again on purpose (a reason is required): a NEW private link (the old one stops working), the
   * current camp details and coordinators, the same reference number, subject and answer.
   */
  async resend(id: string, reason: string, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    const ctx = await this.letterContext(inv.campId, inv.disciplineId, inv.studentId, LINK_PLACEHOLDER);
    if (!ctx.studentEmail) throw new AppError(HttpStatus.CONFLICT, 'NO_EMAIL', 'This student has no usable e-mail address.');
    const { token, hash } = newToken();
    const brand = await loadEmailBrand(this.settings, this.config);
    await this.prisma.$transaction(async (tx) => {
      const values = { ...ctx.values, reference_number: inv.referenceNumber };
      const ids = await this.queueEmails(tx, brand, { ...values, confirmation_link: this.link(token) }, ctx.template, ctx.studentEmail!, inv.studentId, ctx.copies);
      await tx.campInvitation.update({
        where: { id },
        data: {
          tokenHash: hash, templateSubject: ctx.template.subject, templateBody: ctx.template.body, values, studentEmail: ctx.studentEmail!,
          teacherEmails: ctx.copies.map((c) => c.email), studentDeliveryId: ids.student, teacherDeliveryIds: ids.teachers,
          resendCount: { increment: 1 }, sentById: caller.id, sentAt: new Date(),
        },
      });
      await this.notifyStudent(tx, inv.studentId, id, values);
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_RESENT', entity: 'CampInvitation', entityId: id, metadata: { reason: reason.slice(0, 500), referenceNumber: inv.referenceNumber } }, tx);
    });
    return { resent: true };
  }

  private invitationSummary(
    i: { id: string; referenceNumber: string; sentAt: Date; resendCount: number; response: string; respondedAt: Date | null; responseCount: number; studentDeliveryId: string | null; teacherDeliveryIds: string[] },
    statuses: Map<string, string>,
  ) {
    const student = i.studentDeliveryId ? statuses.get(i.studentDeliveryId) ?? 'PENDING' : 'PENDING';
    const teachers = i.teacherDeliveryIds.map((d) => statuses.get(d) ?? 'PENDING');
    return {
      id: i.id, referenceNumber: i.referenceNumber, sentAt: i.sentAt, resendCount: i.resendCount, response: i.response, respondedAt: i.respondedAt,
      responseCount: i.responseCount, studentDelivery: student, teacherDeliveries: teachers, failed: student === 'FAILED' || teachers.includes('FAILED'),
    };
  }

  private async deliveryStatuses(ids: (string | null)[]): Promise<Map<string, string>> {
    const list = ids.filter((x): x is string => !!x);
    if (!list.length) return new Map();
    const rows = await this.prisma.emailDelivery.findMany({ where: { id: { in: list } }, select: { id: true, status: true } });
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  /**
   * Each school's own e-mail address(es) for the "Cc: Head of School" copy: the active EMAIL contacts marked primary,
   * or else the oldest active one. Only usable addresses. As for predefined e-mails: read through the school, E-MAIL
   * contacts only (never a phone), and never written (school-directory.guard.spec.ts).
   */
  private async schoolEmailsBySchool(schoolIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!schoolIds.length) return out;
    const schools = await this.prisma.school.findMany({
      where: { id: { in: [...new Set(schoolIds)] } },
      select: { id: true, contacts: { where: { type: 'EMAIL', removedAt: null }, select: { value: true, isPrimary: true }, orderBy: { createdAt: 'asc' } } },
    });
    for (const s of schools) {
      const usable = s.contacts.filter((c) => isUsableEmail(c.value));
      const primary = usable.filter((c) => c.isPrimary);
      const chosen = primary.length ? primary : usable.slice(0, 1);
      if (chosen.length) out.set(s.id, [...new Set(chosen.map((c) => c.value))]);
    }
    return out;
  }

  /** The active PRIMARY teachers (Olympiad coordinators) of each school. */
  private async coordinatorsBySchool(schoolIds: string[]): Promise<Map<string, Coordinator[]>> {
    const out = new Map<string, Coordinator[]>();
    if (!schoolIds.length) return out;
    const rows = await this.prisma.teacherSchoolAssignment.findMany({
      where: { schoolId: { in: [...new Set(schoolIds)] }, role: 'PRIMARY', isActive: true, teacher: { isActive: true, role: 'TEACHER' } },
      select: { schoolId: true, teacher: { select: { firstName: true, lastName: true, email: true } } },
      orderBy: { createdAt: 'asc' },
    });
    for (const r of rows) out.set(r.schoolId, [...(out.get(r.schoolId) ?? []), { name: personName(r.teacher), email: r.teacher.email }]);
    return out;
  }

  private async names(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await this.prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, firstName: true, lastName: true } });
    return new Map(rows.map((r) => [r.id, personName(r)]));
  }

  private link(token: string): string {
    const app = (this.config.get<string>('APP_URL') ?? 'https://lms.rwandaolympiadfoundation.org').replace(/\/+$/, '');
    // The code is in the URL FRAGMENT: browsers never send "#…" to any server (no hosting or proxy log, no Referer). The
    // page reads it, removes it from the address, and sends it to the API in request bodies only (SEC-05).
    return `${app}/camp/confirm#token=${encodeURIComponent(token)}`;
  }

  // ── The student's answer (public, private link) ────────────────────────────────────────────────────────────────

  private async byToken(token: string) {
    if (!isTokenShape(token)) throw new NotFoundException('This link is not valid.');
    const inv = await this.prisma.campInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { camp: { select: { confirmationDeadline: true } } },
    });
    if (!inv) throw new NotFoundException('This link is not valid. If you received a newer invitation e-mail, use the link in that one.');
    return inv;
  }

  private isOpen(inv: { camp: { confirmationDeadline: Date } }): boolean {
    return inv.camp.confirmationDeadline.getTime() > Date.now();
  }

  /** The signed-in student's portal page: where the letter and the answer can always be found again. */
  private portalLink(): string {
    const app = (this.config.get<string>('APP_URL') ?? 'https://lms.rwandaolympiadfoundation.org').replace(/\/+$/, '');
    return `${app}${STUDENT_PAGE}`;
  }

  async publicView(token: string) {
    return this.present(await this.byToken(token));
  }

  /** What the student sees of an invitation, on the private link and in the portal alike. */
  private present(inv: Awaited<ReturnType<CampInvitationsService['byToken']>>) {
    const v = inv.values as LetterValues;
    return {
      referenceNumber: inv.referenceNumber, studentName: v.student_name, studentFirstName: v.student_first_name, schoolName: v.school_name, subject: v.subject,
      camp: { name: v.camp_name, dates: v.camp_dates, venue: v.venue, reportingDate: v.reporting_date, reportingTime: v.reporting_time },
      confirmationDeadline: inv.camp.confirmationDeadline,
      deadlineText: v.confirmation_deadline,
      open: this.isOpen(inv),
      // Only what identifies the answer: attendance and the expected arrival. Phone numbers, the guardian's name and the
      // notes are never returned on the private link (staff see them; a leaked link must not reveal them).
      answer: inv.response === 'PENDING' ? null : {
        response: inv.response, arrivalDate: inv.arrivalDate, arrivalTime: inv.arrivalTime, respondedAt: inv.respondedAt,
      },
    };
  }

  async publicPdf(token: string) {
    const inv = await this.byToken(token);
    const values = { ...(inv.values as LetterValues), confirmation_link: this.link(token) };
    return {
      fileName: `${inv.referenceNumber.replace(/\//g, '-')}.pdf`,
      pdf: await letterPdf(await this.letterheadBytes(), fillBlocks(parseBody(inv.templateBody), values), { title: fill(inv.templateSubject, values) }, this.signatureBytes()),
    };
  }

  /**
   * The student's answer. Until the deadline it can be changed (the latest answer counts; each one is counted and
   * audited). "I will attend" confirms THIS paper's camp selection; a later decline undoes only what this invitation did.
   */
  async respond(token: string, input: ResponseInput) {
    await this.applyAnswer(await this.byToken(token), input, null);
    return this.publicView(token);
  }

  // ── The signed-in student's own invitations (portal) ──────────────────────────────────────────────────────────

  /**
   * The signed-in student's invitations, newest first: the same view as the private link, with the id. A student who
   * lost or never received the e-mail still finds the letter and answers here.
   */
  async mine(studentId: string) {
    const rows = await this.prisma.campInvitation.findMany({
      where: { studentId },
      include: { camp: { select: { confirmationDeadline: true } } },
      orderBy: { sentAt: 'desc' },
    });
    return rows.map((inv) => ({ id: inv.id, ...this.present(inv) }));
  }

  /** Only the student's own invitation; anyone else's is indistinguishable from a missing one. */
  private async ownInvitation(studentId: string, id: string) {
    const inv = await this.prisma.campInvitation.findFirst({
      where: { id, studentId },
      include: { camp: { select: { confirmationDeadline: true } } },
    });
    if (!inv) throw new NotFoundException('Invitation not found.');
    return inv;
  }

  /** The official letter; its confirmation link leads to the portal page (the private link's code is never stored). */
  async minePdf(studentId: string, id: string) {
    const inv = await this.ownInvitation(studentId, id);
    const values = { ...(inv.values as LetterValues), confirmation_link: this.portalLink() };
    return {
      fileName: `${inv.referenceNumber.replace(/\//g, '-')}.pdf`,
      pdf: await letterPdf(await this.letterheadBytes(), fillBlocks(parseBody(inv.templateBody), values), { title: fill(inv.templateSubject, values) }, this.signatureBytes()),
    };
  }

  /** The same answer as on the private link (same rules, same deadline), given while signed in. */
  async answerMine(studentId: string, id: string, input: ResponseInput) {
    await this.applyAnswer(await this.ownInvitation(studentId, id), input, studentId);
    return { id, ...this.present(await this.ownInvitation(studentId, id)) };
  }

  /** Record an answer: from the private link (studentId null: not signed in) or from the student's portal. */
  private async applyAnswer(inv: Awaited<ReturnType<CampInvitationsService['byToken']>>, input: ResponseInput, studentId: string | null) {
    if (!this.isOpen(inv)) throw new AppError(HttpStatus.CONFLICT, 'RESPONSES_CLOSED', 'The confirmation deadline has passed. Please contact the organisers.');
    const problems = responseProblems(input);
    if (problems.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_RESPONSE', "Give your expected arrival date and time, and your parent's or guardian's name and phone number.", { problems });
    const text = (s: string | null | undefined, max: number) => (s?.replace(/\p{Cc}/gu, ' ').trim().slice(0, max) || null);
    const attending = input.attending;
    const data = {
      response: attending ? ('ATTENDING' as const) : ('DECLINED' as const),
      arrivalDate: attending ? input.arrivalDate! : null, arrivalTime: attending ? input.arrivalTime! : null,
      contactPhone: text(input.contactPhone, 30), guardianName: text(input.guardianName, 120), guardianPhone: text(input.guardianPhone, 30), notes: text(input.notes, 1000),
      respondedAt: new Date(), responseCount: { increment: 1 },
    };
    await this.prisma.campInvitation.update({ where: { id: inv.id }, data });

    // The camp selection of THIS paper only (the student's selected paper in the camper's subject), when there is one:
    // a student invited without a selected paper (owner 2026-12-10: any student may be invited) changes no selection.
    const submissionId = inv.submissionId;
    let selection: 'CONFIRMED' | 'SELECTED' | 'UNCHANGED' = 'UNCHANGED';
    if (submissionId) {
      const actor = { userId: studentId, role: 'STUDENT', via: 'LMS' as const, label: studentId ? 'Student (camp invitation answer, signed in)' : 'Student (camp invitation answer)' };
      const current = await this.prisma.submissionCampSelection.findUnique({ where: { submissionId }, select: { status: true } });
      if (attending && current?.status === 'SELECTED') {
        const r = await this.campSelection.apply(submissionId, { status: 'CONFIRMED' }, null, actor);
        if (r.outcome === 'APPLIED') { selection = 'CONFIRMED'; await this.prisma.campInvitation.update({ where: { id: inv.id }, data: { confirmedSelection: true } }); }
      } else if (!attending && inv.confirmedSelection && current?.status === 'CONFIRMED') {
        const r = await this.campSelection.apply(submissionId, { status: 'SELECTED' }, null, actor);
        if (r.outcome === 'APPLIED') selection = 'SELECTED';
        await this.prisma.campInvitation.update({ where: { id: inv.id }, data: { confirmedSelection: false } });
      }
      if (selection !== 'UNCHANGED') await this.markSheetsDirty(submissionId);
    }
    await this.audit.log({
      actorId: studentId, actorRole: 'STUDENT', action: 'CAMP_INVITATION_ANSWERED', entity: 'CampInvitation', entityId: inv.id,
      metadata: { response: data.response, referenceNumber: inv.referenceNumber, campSelection: selection, via: studentId ? 'PORTAL' : 'LINK' },
    });
  }

  /** The spreadsheets of that examination show the change at their next synchronisation (as the camp selection page does). */
  private async markSheetsDirty(submissionId: string) {
    const s = await this.prisma.testSubmission.findUnique({ where: { id: submissionId }, select: { testId: true } });
    if (s) await this.prisma.googleSheet.updateMany({ where: { testId: s.testId, status: 'ACTIVE' }, data: { dirtyAt: new Date() } });
  }
}
