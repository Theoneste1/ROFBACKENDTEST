/**
 * December Camp invitation letters (owner 2026-12-11): the editable text (template), each student's letter data and its
 * designed PDF (letter-design.ts).
 *
 *  - Until publication a letter follows the camp's CURRENT details and the current template ("regeneration if camp
 *    information changes before invitations are sent"); at publication its data is frozen on the invitation, so a sent
 *    letter never changes.
 *  - Contact details come from the platform settings (support e-mail and phone) and the official letterhead's address;
 *    the signatory from the camp's configuration. Nothing is invented.
 */
import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  CLOSING, DEFAULT_BODY, DEFAULT_SUBJECT, PLACEHOLDERS, QUESTIONS_PERSON, ROF_ADDRESS, ROF_WEBSITE, arrivalText, fill, fillBlocks, formatDayMonthYear, formatLetterDate, formatUsDate,
  letterTitle, parseBody, subjectName, templateProblems, type LetterValues,
} from './camp-invitations.rules.js';
import { DEFAULT_SIGNATURE_PNG_BASE64, signatureAllowed } from './default-signature.js';
import { registerAttachmentSource, type EmailAttachment } from '../email/attachment-sources.js';
import { OFFICIAL_SITE_URL, emailSiteUrl } from '../email/email-brand.js';
import { consentFileName, consentFormPdf } from './consent-form.js';
import { campLetterPdf, schoolLetterPdf, type LetterData, type SchoolLetterData } from './letter-design.js';
import { ROF_LOGO_JPEG_BASE64 } from './rof-logo.js';

const TEMPLATE_ID = 'default';
export const STUDENT_PAGE = '/student/camp-invitations';

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();

/** What a letter needs about the camp. */
export interface LetterCamp {
  campName: string; year: number; campDates: string; venue: string; reportingDate: string; reportingTime: string;
  arrivalMode: 'EXACT_TIME' | 'PERIODS'; arrivalPeriods: string[]; departure: string | null; arrivalInstructions: string | null; additionalInstructions: string | null;
  whatToBring: string[];
  confirmationDeadline: Date; signatoryName: string | null; signatoryTitle: string | null;
}

/** A letter's frozen data (CampInvitation.values). */
export interface FrozenLetter { letter: LetterData; values: LetterValues; subject: string }

/** What a camp e-mail attaches when it is sent (CampEmail.attach). */
export interface CampEmailAttach { schoolLetter?: SchoolLetterData; invitationIds?: string[] }

/** At most this many students' letters are attached to one e-mail (about 150 KB each); beyond, the e-mail links to the LMS. */
export const MAX_ATTACHED_LETTERS = 30;

/** "ISHIMWE_ISAAC_Physics_December_Camp_2026.pdf", as the foundation's letters were named. */
export const letterFileName = (studentName: string, campName: string) =>
  `${`${studentName}_${campName}`.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 120) || 'camp-letter'}.pdf`;

@Injectable()
export class CampLettersService implements OnModuleInit {
  private readonly logger = new Logger(CampLettersService.name);
  private logo: Uint8Array | null = null;
  private signature: Uint8Array | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  // ── Links ───────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The LMS address in letters and e-mails: the official one, never the hosting address (owner 2026-12-12: no Netlify link). */
  appUrl(): string {
    return (emailSiteUrl(this.config.get<string>('APP_URL')) ?? OFFICIAL_SITE_URL).replace(/\/+$/, '');
  }

  /** The short address printed in letters (owner 2026-12-12): the website forwards /camp to the student's invitations. */
  shortLink(): string {
    return `${this.appUrl().replace(/^https?:\/\//, '')}/camp`;
  }

  /** The student's own invitation (signed in): /student/camp-confirmation/<id>; another student's is refused. */
  studentLink(invitationId: string): string {
    return `${this.appUrl()}/student/camp-confirmation/${encodeURIComponent(invitationId)}`;
  }

  /** The school representatives' page (signed in), only their own school's students. */
  schoolLink(): string {
    return `${this.appUrl()}/teacher/camp-invitations`;
  }

  // ── Template ────────────────────────────────────────────────────────────────────────────────────────────────────

  private templateRow() {
    return this.prisma.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID } });
  }

  /** The template in use: the saved one, else the built-in default. */
  async currentTemplate(): Promise<{ subject: string; body: string }> {
    const row = await this.templateRow();
    return row ? { subject: row.subject, body: row.body } : { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY };
  }

  async template() {
    const row = await this.templateRow();
    const ids = [row?.createdById, row?.updatedById].filter((x): x is string => !!x);
    const people = new Map((await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } })).map((u) => [u.id, personName(u)]));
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
    };
  }

  async saveTemplate(subject: string, body: string, caller: CallerCtx) {
    const p = templateProblems(subject, body);
    if (p.empty || p.tooLong || p.unknown.length || p.missing.length) {
      const message = p.empty ? 'The subject and the letter cannot be empty.'
        : p.tooLong ? 'The subject (200 characters) or the letter (20,000 characters) is too long.'
          : p.unknown.length ? `Unknown placeholder${p.unknown.length > 1 ? 's' : ''}: ${p.unknown.map((x) => `{{${x}}}`).join(', ')}.`
            : `The template must contain ${p.missing.join(' and ')}.`;
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP_TEMPLATE', message, p);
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

  async restoreTemplate(caller: CallerCtx) {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.campInvitationTemplate.findUnique({ where: { id: TEMPLATE_ID }, select: { subject: true, body: true } });
      if (!row || (row.subject === DEFAULT_SUBJECT && row.body === DEFAULT_BODY)) return;
      await tx.campInvitationTemplate.update({ where: { id: TEMPLATE_ID }, data: { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY, updatedById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_TEMPLATE_RESTORED', entity: 'CampInvitationTemplate', entityId: TEMPLATE_ID, metadata: {} }, tx);
    });
    return this.template();
  }

  // ── Letters ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The foundation's contacts for the letter's header and footer (settings; the official letterhead's address). */
  async contact(): Promise<LetterData['contact']> {
    const [email, phone] = await Promise.all([this.settings.get('platform.supportEmail'), this.settings.get('support.phone')]);
    return { address: ROF_ADDRESS, email: (email as string | null) || null, phone: (phone as string | null) || null, website: ROF_WEBSITE.replace(/^https?:\/\//, '') };
  }

  /**
   * One student's letter. `reference` is the reference number (or a placeholder before publication); `invitationId`
   * gives the student's own link (a placeholder link for a sample).
   */
  async build(a: {
    camp: LetterCamp; subjectName: string; student: { firstName: string; lastName: string };
    school: { name: string; district: string | null } | null; reference: string; invitationId: string | null; date?: Date;
    template?: { subject: string; body: string };
  }): Promise<FrozenLetter> {
    const t = a.template ?? (await this.currentTemplate());
    const link = a.invitationId ? this.studentLink(a.invitationId) : `${this.appUrl()}/student/camp-invitations`;
    const date = a.date ?? new Date();
    const values: LetterValues = {
      student_name: personName(a.student), student_first_name: a.student.firstName.trim(),
      school_name: a.school?.name ?? 'your school', school_district: a.school?.district?.trim() ?? '',
      subject: a.subjectName, camp_name: a.camp.campName, camp_dates: a.camp.campDates, venue: a.camp.venue,
      reporting_date: a.camp.reportingDate, reporting_time: a.camp.reportingTime, confirmation_link: link,
      confirmation_deadline: formatLetterDate(a.camp.confirmationDeadline), reference_number: a.reference, letter_date: formatLetterDate(date),
    };
    const arrival = arrivalText(a.camp);
    const contact = await this.contact();
    const letter: LetterData = {
      reference: a.reference,
      date: formatUsDate(date),
      title: letterTitle(a.camp.campName),
      student: { name: values.student_name, school: values.school_name, district: values.school_district },
      subject: a.subjectName,
      greeting: `Dear ${values.student_name},`,
      blocks: fillBlocks(parseBody(t.body), values),
      camp: {
        name: a.camp.campName, dates: a.camp.campDates, venue: a.camp.venue, arrival, departure: a.camp.departure?.trim() || null,
        arrivalInstructions: a.camp.arrivalInstructions?.trim() || null, additionalInstructions: a.camp.additionalInstructions?.trim() || null,
        whatToBring: a.camp.whatToBring.filter((x) => x.trim()),
      },
      confirmation: {
        deadline: formatDayMonthYear(a.camp.confirmationDeadline), link, site: this.appUrl().replace(/^https?:\/\//, ''), shortLink: this.shortLink(),
        arrivalNote: a.camp.arrivalMode === 'PERIODS'
          ? 'Tell us whether you will attend and choose your expected arrival date and period. If you cannot attend, please tell us why.'
          : 'Tell us whether you will attend and your expected arrival date and time. If you cannot attend, please tell us why.',
      },
      signatory: a.camp.signatoryName?.trim() ? { name: a.camp.signatoryName.trim(), title: a.camp.signatoryTitle?.trim() || '' } : null,
      closing: CLOSING,
      contact,
      questions: { email: contact.email, whatsapp: contact.phone, person: QUESTIONS_PERSON },
    };
    return { letter, values, subject: fill(t.subject, values).slice(0, 200) };
  }

  /** The designed PDF of a letter. */
  pdf(letter: LetterData, title: string): Promise<Uint8Array> {
    this.logo ??= new Uint8Array(Buffer.from(ROF_LOGO_JPEG_BASE64, 'base64'));
    this.signature ??= new Uint8Array(Buffer.from(DEFAULT_SIGNATURE_PNG_BASE64, 'base64'));
    // Obed Nsanzimfura's signature, only under his own name (owner 2026-12-11); another signatory: name and title only.
    return campLetterPdf(letter, { logoJpeg: this.logo, signaturePng: signatureAllowed(letter.signatory) ? this.signature : null }, { title });
  }

  /** A sample letter (sample student and school), for a camp and a subject, of the current or a draft template. */
  async samplePdf(camp: LetterCamp, subject: string, draft?: { subject?: string; body?: string }) {
    const current = await this.currentTemplate();
    const t = { subject: draft?.subject ?? current.subject, body: draft?.body ?? current.body };
    const f = await this.build({
      camp, subjectName: subject, student: { firstName: 'Aline', lastName: 'Uwase (sample)' }, school: { name: 'Sample Secondary School', district: 'Gasabo' },
      reference: 'ROF/CAMP/(sample)', invitationId: null, template: t,
    });
    return this.pdf(f.letter, `${f.subject} (sample)`);
  }

  /** The sent letter of an invitation (its frozen data), or null when it is not sent. */
  async sentLetter(id: string): Promise<{ pdf: Uint8Array; fileName: string } | null> {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, select: { status: true, values: true, camp: { select: { campName: true } } } });
    const f = inv?.values as unknown as FrozenLetter | null;
    if (!inv || inv.status !== 'PUBLISHED' || !f) return null;
    return { pdf: await this.pdf(f.letter, f.subject), fileName: letterFileName(f.letter.student.name, inv.camp.campName) };
  }

  // ── The parental release form (owner 2026-12-12) ─────────────────────────────────────────────────────────────────

  /** The parental release form for a letter's student and camp (the form's text, the camp's name and campsite). */
  consentPdf(letter: Pick<LetterData, 'student' | 'camp' | 'subject'>): Promise<Uint8Array> {
    this.logo ??= new Uint8Array(Buffer.from(ROF_LOGO_JPEG_BASE64, 'base64'));
    return consentFormPdf({ studentName: letter.student.name, campName: letter.camp.name, subject: letter.subject, venue: letter.camp.venue }, { logoJpeg: this.logo });
  }

  /** The form of a sent invitation (from its frozen letter, so it matches the letter), or null when it is not sent. */
  async sentConsentForm(id: string): Promise<{ pdf: Uint8Array; fileName: string } | null> {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, select: { status: true, values: true } });
    const f = inv?.values as unknown as FrozenLetter | null;
    if (!inv || inv.status !== 'PUBLISHED' || !f) return null;
    return { pdf: await this.consentPdf(f.letter), fileName: consentFileName(f.letter.student.name) };
  }

  // ── The school's letter ─────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The letter to a school about its students (owner 2026-12-11): it thanks the school and lists the students with
   * their Olympiad and camp. `invitations` must all be this school's (the callers select them by school).
   */
  async schoolLetter(school: { name: string; district: string | null }, invitations: {
    studentName: string; olympiad: string; camp: LetterCamp & { id: string };
  }[], date = new Date()): Promise<SchoolLetterData> {
    const camps = [...new Map(invitations.map((i) => [i.camp.id, i.camp])).values()];
    const first = camps[0];
    const contact = await this.contact();
    const year = first?.year ?? date.getFullYear();
    const deadline = camps.map((c) => c.confirmationDeadline).sort((a, b) => a.getTime() - b.getTime())[0] ?? date;
    return {
      date: formatUsDate(date),
      title: `Students of ${school.name} invited to the Rwanda Olympiad December Camp ${year}`,
      school: { name: school.name, district: school.district?.trim() ?? '' },
      students: [...invitations].sort((a, b) => a.olympiad.localeCompare(b.olympiad) || a.studentName.localeCompare(b.studentName))
        .map((i) => ({ name: i.studentName, olympiad: i.olympiad, camp: i.camp.campName })),
      camps: camps.map((c) => ({ name: c.campName, dates: c.campDates, venue: c.venue, arrival: arrivalText(c), departure: c.departure?.trim() || null })),
      deadline: formatDayMonthYear(deadline),
      link: this.schoolLink(),
      questions: { email: contact.email, whatsapp: contact.phone, person: QUESTIONS_PERSON },
      signatory: first?.signatoryName?.trim() ? { name: first.signatoryName.trim(), title: first.signatoryTitle?.trim() || '' } : null,
      contact,
    };
  }

  schoolPdf(d: SchoolLetterData): Promise<Uint8Array> {
    this.logo ??= new Uint8Array(Buffer.from(ROF_LOGO_JPEG_BASE64, 'base64'));
    this.signature ??= new Uint8Array(Buffer.from(DEFAULT_SIGNATURE_PNG_BASE64, 'base64'));
    return schoolLetterPdf(d, { logoJpeg: this.logo, signaturePng: signatureAllowed(d.signatory) ? this.signature : null }, { title: d.title });
  }

  schoolFileName = (schoolName: string) => `${`${schoolName}_December_Camp_students`.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 120)}.pdf`;

  // ── Letters attached to the camp e-mails (made when each e-mail is sent) ───────────────────────────────────────

  onModuleInit() {
    registerAttachmentSource('camp', (ids) => this.attachments(ids));
  }

  /** The documents of camp e-mails: the student's own letter, a school letter, or the students' letters of a notice. */
  async attachments(deliveryIds: string[]): Promise<Map<string, EmailAttachment[] | null>> {
    const rows = await this.prisma.campEmail.findMany({ where: { deliveryId: { in: deliveryIds } }, select: { deliveryId: true, kind: true, invitationId: true, attach: true } });
    const out = new Map<string, EmailAttachment[] | null>();
    const pdf = (content: Uint8Array, filename: string): EmailAttachment => ({ filename, content: Buffer.from(content), contentType: 'application/pdf' });
    for (const r of rows) {
      try {
        const files: EmailAttachment[] = [];
        const a = (r.attach ?? {}) as CampEmailAttach;
        const toStudent = (r.kind === 'STUDENT_INVITATION' || r.kind === 'STUDENT_RESEND') && !!r.invitationId;
        const ids = [...(toStudent ? [r.invitationId!] : []), ...(a.invitationIds ?? [])];
        if (a.schoolLetter) files.push(pdf(await this.schoolPdf(a.schoolLetter), this.schoolFileName(a.schoolLetter.school.name)));
        for (const id of ids.slice(0, MAX_ATTACHED_LETTERS)) {
          const l = await this.sentLetter(id);
          if (l) files.push(pdf(l.pdf, l.fileName));
        }
        // The student's invitation (and its resend) also carries the parental release form to sign (owner 2026-12-12).
        if (toStudent) {
          const form = await this.sentConsentForm(r.invitationId!);
          if (form) files.push(pdf(form.pdf, form.fileName));
        }
        out.set(r.deliveryId, files);
      } catch (e) {
        this.logger.error(`Camp e-mail ${r.deliveryId}: its letters could not be made (${(e as Error).message}).`);
        out.set(r.deliveryId, null);
      }
    }
    return out;
  }

  subjectName = subjectName;
}
