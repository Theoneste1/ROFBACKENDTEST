/**
 * The December Camp e-mails (owner 2026-12-11, §8): student invitation, school notification, student confirmation,
 * student reminder, school reminder and invitation resend. Every e-mail goes through the existing outbox
 * (EmailDelivery: sent in the background, retried with back-off, failures visible) and is recorded as a CampEmail
 * (the communication history). The letters are attached as PDFs (owner 2026-12-11), made when each e-mail is sent
 * (CampLettersService.attachments): the student's own letter, the school's letter, or a notice's students' letters.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { loadEmailBrand } from '../email/email-brand.js';
import { renderEmail, type EmailBrand } from '../email/templates.js';
import type { CampEmailKind, Prisma } from '../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { CampLettersService, MAX_ATTACHED_LETTERS, type CampEmailAttach } from './camp-letters.service.js';

export interface QueueArgs {
  campId: string | null;
  kind: CampEmailKind;
  recipient: string;
  recipientId?: string | null;
  invitationId?: string | null;
  schoolId?: string | null;
  publicationId?: string | null;
  studentCount?: number | null;
  createdById?: string | null;
  noticeId?: string | null;
  /** The notice recipient (school, person or address): one e-mail per recipient, address and part (unique). */
  noticeRecipientId?: string | null;
  /** A school's or a person's letters over several e-mails: 1, 2, … */
  part?: number;
  /** Documents attached when it is sent (the student invitation and its resend attach the student's letter anyway). */
  attach?: CampEmailAttach | null;
  subject: string;
  content: Parameters<typeof renderEmail>[0];
}

/** Split letters over e-mails of at most MAX_ATTACHED_LETTERS (always at least one, possibly empty). */
export function letterParts<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += MAX_ATTACHED_LETTERS) out.push(items.slice(i, i + MAX_ATTACHED_LETTERS));
  return out.length ? out : [[]];
}

/** One line per student in a school e-mail. */
export interface SchoolStudentLine { name: string; camp: string; subject: string; status?: string; school?: string }

const listOf = (students: SchoolStudentLine[]) => students
  .map((s) => `• ${s.name}${s.school ? ` (${s.school})` : ''} — ${s.subject} Olympiad, ${s.camp}${s.status ? ` — ${s.status}` : ''}`).join('\n');

@Injectable()
export class CampMailerService {
  constructor(
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
    private readonly letters: CampLettersService,
  ) {}

  brand(): Promise<EmailBrand> {
    return loadEmailBrand(this.settings, this.config);
  }

  /** Queue one e-mail in the outbox and record it (in the caller's transaction). Returns the CampEmail id. */
  async queue(tx: Prisma.TransactionClient, brand: EmailBrand, a: QueueArgs): Promise<string> {
    const mail = renderEmail(a.content, brand);
    const attaches = a.kind === 'STUDENT_INVITATION' || a.kind === 'STUDENT_RESEND' || !!a.attach?.schoolLetter || !!a.attach?.invitationIds?.length;
    const delivery = await tx.emailDelivery.create({
      data: {
        recipientEmail: a.recipient, recipientId: a.recipientId ?? null, subject: a.subject.slice(0, 200), body: mail.text, html: mail.html,
        attachmentSource: attaches ? 'camp' : null,
      },
      select: { id: true },
    });
    const row = await tx.campEmail.create({
      data: {
        campId: a.campId, kind: a.kind, invitationId: a.invitationId ?? null, schoolId: a.schoolId ?? null, publicationId: a.publicationId ?? null,
        recipient: a.recipient, deliveryId: delivery.id, studentCount: a.studentCount ?? null, createdById: a.createdById ?? null,
        noticeId: a.noticeId ?? null, noticeRecipientId: a.noticeRecipientId ?? null, part: a.part ?? 1, ...(a.attach && { attach: a.attach as unknown as Prisma.InputJsonValue }),
      },
      select: { id: true },
    });
    return row.id;
  }

  // ── The six e-mails ──────────────────────────────────────────────────────────────────────────────────────────

  /** 1 / 6. The student's invitation (or its resend): congratulations, the camp, the deadline, the link to the letter. */
  studentInvitation(v: { firstName: string; subject: string; campName: string; campSubject: string; dates: string; venue: string; deadline: string; link: string; resend?: boolean }) {
    return {
      subject: v.resend ? `${v.subject} (sent again)` : v.subject,
      content: {
        firstName: v.firstName,
        heading: v.subject,
        body: [
          `Congratulations! You have been selected for the ${v.campName} (${v.campSubject}).`,
          `Dates: ${v.dates}\nVenue: ${v.venue}`,
          `Your official invitation letter is attached to this e-mail (PDF), and it is always in the ROF LMS. Sign in to confirm whether you will attend and when you expect to arrive. Please confirm before ${v.deadline}.`,
          `The Parental Release Form is also attached. Ask your parent or guardian to fill it in and sign it, then upload it in the ROF LMS on your invitation page (a PDF or a clear photo) before ${v.deadline}. You may confirm your attendance first and upload the signed form later.`,
          v.resend ? 'This e-mail is sent again: your invitation and any answer you already gave are unchanged.' : '',
        ].filter(Boolean).join('\n\n'),
        action: { label: 'Open my invitation', url: v.link },
        note: 'If you are not signed in, the link takes you to the sign-in page first and then straight back to your invitation. Only you can see it.',
      },
    };
  }

  /** The student's camp was changed by an administrator (owner 2026-12-23); the new letter is attached. */
  studentCampChanged(v: { firstName: string; subject: string; fromCamp: string; fromSubject: string; campName: string; campSubject: string; dates: string; venue: string; answered: boolean; link: string }) {
    return {
      subject: `Your camp has changed: ${v.campName} (${v.campSubject})`,
      content: {
        firstName: v.firstName,
        heading: `Your camp has changed: ${v.campSubject}`,
        body: [
          `The Rwanda Olympiad Foundation has moved you from the ${v.fromCamp} (${v.fromSubject}) to the ${v.campName} (${v.campSubject}).`,
          `Dates: ${v.dates}\nVenue: ${v.venue}`,
          'Your new invitation letter is attached to this e-mail (PDF), and it is always in the ROF LMS.',
          v.answered
            ? 'Your answer, your arrival details and your parental release form are kept: you do not need to do anything again. Open your invitation if you need to change them.'
            : 'Sign in to confirm whether you will attend and when you expect to arrive.',
          'If you have a question, reply to this e-mail or contact the Rwanda Olympiad Foundation.',
        ].join('\n\n'),
        action: { label: 'Open my invitation', url: v.link },
        note: 'If you are not signed in, the link takes you to the sign-in page first and then straight back to your invitation. Only you can see it.',
      },
    };
  }

  /**
   * 2. The school's notification (owner 2026-12-11): thanks for supporting its students, who was invited to which camp;
   * attached, the school letter and every one of its students' letters, so a school without an LMS account has them
   * all. Above MAX_ATTACHED_LETTERS students, the letters come in several e-mails: e-mail 1 has the school letter and
   * the first letters, the next ones (schoolLettersPart) the following letters.
   */
  schoolInvitation(v: { schoolName: string; students: SchoolStudentLine[]; deadline: string; parts?: number }) {
    const n = v.students.length;
    const parts = v.parts ?? 1;
    const subject = `${n} student${n === 1 ? '' : 's'} of ${v.schoolName} invited to the Rwanda Olympiad December Camp${parts > 1 ? ` (e-mail 1 of ${parts})` : ''}`;
    return {
      subject,
      content: {
        greeting: `Dear Head of ${v.schoolName},`,
        heading: subject,
        body: [
          `On behalf of the Rwanda Olympiad Foundation, thank you for supporting your students to take part in this year's Rwanda National Olympiad competitions. We are pleased to inform you that the following student${n === 1 ? ' has' : 's have'} been invited to the Rwanda Olympiad December Camp:`,
          listOf(v.students),
          parts > 1
            ? `Attached: our letter to the school and the first ${MAX_ATTACHED_LETTERS} students' invitation letters (PDF). The other students' letters follow in ${parts - 1} more e-mail${parts > 2 ? 's' : ''} with the same subject.`
            : `Attached: our letter to the school and ${n === 1 ? "the student's invitation letter" : "each student's invitation letter"} (PDF).`,
          `Each student must confirm attendance and expected arrival in the ROF LMS before ${v.deadline}. We kindly ask you to inform the students and their parents or guardians, and to support them in attending the camp.`,
        ].join('\n\n'),
        action: { label: "Open your school's camp invitations", url: this.letters.schoolLink() },
        note: "School representatives with an ROF LMS teacher account can also see each letter and confirmation there (only your own school's students). Without an account, the attached letters are all you need; reply to this e-mail with any question.",
      },
    };
  }

  /** The following letters of a school (e-mail `part` of `parts`): that e-mail's students, their letters attached. */
  schoolLettersPart(v: { schoolName: string; students: SchoolStudentLine[]; part: number; parts: number }) {
    const subject = `Invitation letters for ${v.schoolName}: Rwanda Olympiad December Camp (e-mail ${v.part} of ${v.parts})`;
    return {
      subject,
      content: {
        greeting: `Dear Head of ${v.schoolName},`,
        heading: subject,
        body: [
          `Following our e-mail about your students invited to the Rwanda Olympiad December Camp, here are the invitation letters (PDF) of:`,
          listOf(v.students),
        ].join('\n\n'),
        action: { label: "Open your school's camp invitations", url: this.letters.schoolLink() },
      },
    };
  }

  /**
   * A notice (owner 2026-12-11) to a person the administrator chose: the students, their school, Olympiad, camp and
   * answer, with their letters attached — over several e-mails above MAX_ATTACHED_LETTERS (e-mail 1 lists everyone);
   * an LMS user also gets the link to the shared page.
   */
  notice(v: { firstName?: string | null; students: SchoolStudentLine[]; message?: string | null; lmsLink?: string | null; part?: number; parts?: number; partStudents?: SchoolStudentLine[] }) {
    const n = v.students.length;
    const part = v.part ?? 1;
    const parts = v.parts ?? 1;
    const subject = `Rwanda Olympiad December Camp: ${n} invited student${n === 1 ? '' : 's'}${parts > 1 ? ` (e-mail ${part} of ${parts})` : ''}`;
    const body = part === 1
      ? [
        v.message?.trim() ?? '',
        `The Rwanda Olympiad Foundation shares with you the following student${n === 1 ? '' : 's'} invited to the December camp:`,
        listOf(v.students),
        parts > 1
          ? `The first ${MAX_ATTACHED_LETTERS} invitation letters are attached (PDF); the others follow in ${parts - 1} more e-mail${parts > 2 ? 's' : ''} with the same subject.`
          : `Their invitation letter${n === 1 ? ' is' : 's are'} attached (PDF).`,
      ]
      : ['The invitation letters (PDF) of the following students, continued:', listOf(v.partStudents ?? [])];
    return {
      subject,
      content: {
        ...(v.firstName ? { firstName: v.firstName } : { greeting: 'Dear colleague,' }),
        heading: subject,
        body: body.filter(Boolean).join('\n\n'),
        ...(v.lmsLink && { action: { label: 'Open in the ROF LMS', url: v.lmsLink } }),
      },
    };
  }

  /** 3. The student's confirmation of their answer. */
  studentConfirmation(v: { firstName: string; campName: string; attending: boolean; arrival: string | null; link: string }) {
    const subject = v.attending ? `Your attendance at the ${v.campName} is confirmed` : `We received your answer for the ${v.campName}`;
    return {
      subject,
      content: {
        firstName: v.firstName,
        heading: subject,
        body: v.attending
          ? `Thank you for confirming that you will attend the ${v.campName}.\n\nExpected arrival: ${v.arrival}.\n\nYou can see or change your answer in the ROF LMS until the confirmation deadline.`
          : `Thank you for letting us know that you will not be able to attend the ${v.campName}.\n\nIf anything changes, you can change your answer in the ROF LMS until the confirmation deadline.`,
        action: { label: 'See my answer', url: v.link },
      },
    };
  }

  /** 4. A reminder to a student who has not answered. */
  studentReminder(v: { firstName: string; campName: string; deadline: string; link: string }) {
    const subject = `Reminder: please confirm your attendance at the ${v.campName}`;
    return {
      subject,
      content: {
        firstName: v.firstName,
        heading: subject,
        body: `You have been selected for the ${v.campName}, and we have not yet received your answer.\n\nPlease sign in to the ROF LMS, read your invitation letter and confirm whether you will attend, and when you expect to arrive, before ${v.deadline}.`,
        action: { label: 'Confirm my attendance', url: v.link },
      },
    };
  }

  /** 4b. A reminder to a student who will attend but has not uploaded the signed parental release form (owner 2026-12-12). */
  studentFormReminder(v: { firstName: string; campName: string; deadline: string; link: string }) {
    const subject = `Reminder: please upload your signed Parental Release Form for the ${v.campName}`;
    return {
      subject,
      content: {
        firstName: v.firstName,
        heading: subject,
        body: `Thank you for confirming that you will attend the ${v.campName}. We have not yet received your Parental Release Form.

Please ask your parent or guardian to fill in and sign the form (it was attached to your invitation e-mail, and you can download it again on your invitation page), then upload it in the ROF LMS (a PDF or a clear photo) before ${v.deadline}.`,
        action: { label: 'Upload my signed form', url: v.link },
      },
    };
  }

  /** 5. A reminder to a school: its students who have not answered yet. */
  schoolReminder(v: { schoolName: string; students: SchoolStudentLine[] }) {
    const n = v.students.length;
    const subject = `Reminder: ${n} student${n === 1 ? '' : 's'} of ${v.schoolName} ${n === 1 ? 'has' : 'have'} not confirmed camp attendance`;
    return {
      subject,
      content: {
        greeting: `Dear Head of ${v.schoolName},`,
        heading: subject,
        body: [
          `The following student${n === 1 ? ' has' : 's have'} not yet confirmed attendance at the ROF December camps:`,
          listOf(v.students),
          'We would be grateful if you could remind them to sign in to the ROF LMS and confirm their attendance and expected arrival as soon as possible.',
        ].join('\n\n'),
        action: { label: "Open your school's camp invitations", url: this.letters.schoolLink() },
      },
    };
  }
}
