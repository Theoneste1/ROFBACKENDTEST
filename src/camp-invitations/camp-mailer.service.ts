/**
 * The December Camp e-mails (owner 2026-12-11, §8): student invitation, school notification, student confirmation,
 * student reminder, school reminder and invitation resend. Every e-mail goes through the existing outbox
 * (EmailDelivery: sent in the background, retried with back-off, failures visible) and is recorded as a CampEmail
 * (the communication history). The letters themselves are never attached: students and school representatives open
 * them in the LMS, signed in.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { loadEmailBrand } from '../email/email-brand.js';
import { renderEmail, type EmailBrand } from '../email/templates.js';
import type { CampEmailKind, Prisma } from '../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { CampLettersService } from './camp-letters.service.js';

export interface QueueArgs {
  campId: string;
  kind: CampEmailKind;
  recipient: string;
  recipientId?: string | null;
  invitationId?: string | null;
  schoolId?: string | null;
  publicationId?: string | null;
  studentCount?: number | null;
  createdById?: string | null;
  subject: string;
  content: Parameters<typeof renderEmail>[0];
}

/** One line per student in a school e-mail. */
export interface SchoolStudentLine { name: string; camp: string; subject: string; status?: string }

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
    const delivery = await tx.emailDelivery.create({
      data: { recipientEmail: a.recipient, recipientId: a.recipientId ?? null, subject: a.subject.slice(0, 200), body: mail.text, html: mail.html },
      select: { id: true },
    });
    const row = await tx.campEmail.create({
      data: {
        campId: a.campId, kind: a.kind, invitationId: a.invitationId ?? null, schoolId: a.schoolId ?? null, publicationId: a.publicationId ?? null,
        recipient: a.recipient, deliveryId: delivery.id, studentCount: a.studentCount ?? null, createdById: a.createdById ?? null,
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
          `Your official invitation letter is ready in the ROF LMS. Sign in to read it and download it as a PDF, then confirm whether you will attend and when you expect to arrive. Please confirm before ${v.deadline}.`,
          v.resend ? 'This e-mail is sent again: your invitation and any answer you already gave are unchanged.' : '',
        ].filter(Boolean).join('\n\n'),
        action: { label: 'Open my invitation', url: v.link },
        note: 'If you are not signed in, the link takes you to the sign-in page first and then straight back to your invitation. Only you can see it.',
      },
    };
  }

  /** 2. The school's notification: how many students were selected, who, for which camp, and the link to their letters. */
  schoolInvitation(v: { schoolName: string; students: SchoolStudentLine[]; deadline: string }) {
    const n = v.students.length;
    const subject = `${n} student${n === 1 ? '' : 's'} of ${v.schoolName} selected for the ROF December Camps`;
    return {
      subject,
      content: {
        greeting: `Dear Head of ${v.schoolName},`,
        heading: subject,
        body: [
          `We are pleased to inform you that ${n} student${n === 1 ? '' : 's'} of ${v.schoolName} ${n === 1 ? 'has' : 'have'} been selected for the Rwanda Olympiad Foundation's December camps:`,
          v.students.map((s) => `• ${s.name} — ${s.camp} (${s.subject})`).join('\n'),
          `Each student has received a personal invitation letter and must confirm attendance and expected arrival in the ROF LMS before ${v.deadline}. Your school's camp page shows every letter (to view or download), each student's camp and whether they have confirmed, with their expected arrival.`,
          'We kindly ask you to inform the students and their parents or guardians, and to encourage them to confirm in time.',
        ].join('\n\n'),
        action: { label: "Open your school's camp invitations", url: this.letters.schoolLink() },
        note: "Sign in with your school's ROF LMS teacher account: you see only your own school's students. If you do not have an account, please reply to this e-mail.",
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
          v.students.map((s) => `• ${s.name} — ${s.camp} (${s.subject})`).join('\n'),
          'We would be grateful if you could remind them to sign in to the ROF LMS and confirm their attendance and expected arrival as soon as possible.',
        ].join('\n\n'),
        action: { label: "Open your school's camp invitations", url: this.letters.schoolLink() },
      },
    };
  }
}
