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
import { HttpStatus, Injectable } from '@nestjs/common';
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
import { DEFAULT_SIGNATURE_PNG_BASE64 } from './default-signature.js';
import { campLetterPdf, type LetterData } from './letter-design.js';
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

@Injectable()
export class CampLettersService {
  private logo: Uint8Array | null = null;
  private signature: Uint8Array | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  // ── Links ───────────────────────────────────────────────────────────────────────────────────────────────────────

  appUrl(): string {
    return (this.config.get<string>('APP_URL') ?? 'https://lms.rwandaolympiadfoundation.org').replace(/\/+$/, '');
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
        deadline: formatDayMonthYear(a.camp.confirmationDeadline), link, site: this.appUrl().replace(/^https?:\/\//, ''),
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
    // The signature image belongs to the signatory of the official letters: printed only when a signatory is named.
    return campLetterPdf(letter, { logoJpeg: this.logo, signaturePng: letter.signatory ? this.signature : null }, { title });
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

  subjectName = subjectName;
}
