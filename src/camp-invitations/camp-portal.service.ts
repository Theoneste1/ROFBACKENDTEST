/**
 * The December Camp invitations seen by the people invited (owner 2026-12-10/11):
 *
 *  - Students (signed in): their own PUBLISHED invitations only — the letter, the camp details and the answer (attend
 *    with the expected arrival, as the camp asks for it, and the parent's or guardian's contacts; or not, with a
 *    reason), changeable until the deadline. Another student's invitation is a 404 (never revealed by an id).
 *  - School representatives (Teachers with an active assignment to the school): their schools' selected students,
 *    letters, camps, answers and expected arrivals — read only; they may remind their students who have not answered.
 *    The school boundary is the invitation's school, checked on every request.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { StorageService } from '../common/storage/storage.service.js';
import { CampSelectionService } from '../google-workspace/camp-selection.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatLetterDate, isUsableEmail, responseProblems, subjectName, type ResponseInput } from './camp-invitations.rules.js';
import { CampInvitationsService, answerData } from './camp-invitations.service.js';
import { CampLettersService, type FrozenLetter } from './camp-letters.service.js';
import { consentFileName } from './consent-form.js';
import { CampMailerService } from './camp-mailer.service.js';

export const CAMP_RESPONSE_NOTIFICATION = 'camp.invitation.answered';

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();

const INCLUDE = {
  camp: true,
  discipline: { select: { name: true } },
  school: { select: { id: true, name: true, district: true } },
  student: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
  consentFile: { select: { storageKey: true, mimeType: true, originalName: true, size: true } },
} as const;
type Inv = Prisma.CampInvitationGetPayload<{ include: typeof INCLUDE }>;

@Injectable()
export class CampPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly campSelection: CampSelectionService,
    private readonly letters: CampLettersService,
    private readonly mailer: CampMailerService,
    private readonly admin: CampInvitationsService,
    private readonly storage: StorageService,
  ) {}

  private isOpen(inv: Inv) {
    return inv.camp.confirmationDeadline.getTime() > Date.now();
  }

  /** What the student (and the school) see of an invitation. Phone numbers are shown to the student and staff only. */
  private present(inv: Inv, opts: { withContacts: boolean }) {
    const c = inv.camp;
    return {
      id: inv.id, referenceNumber: inv.referenceNumber, studentName: personName(inv.student), studentFirstName: inv.student.firstName.trim(),
      schoolName: inv.school?.name ?? null, subject: subjectName(inv.discipline.name), stream: inv.stream,
      camp: {
        id: c.id, name: c.campName, dates: c.campDates, venue: c.venue, reportingDate: c.reportingDate, reportingTime: c.reportingTime,
        arrivalMode: c.arrivalMode, arrivalPeriods: c.arrivalPeriods, departure: c.departure, arrivalInstructions: c.arrivalInstructions,
        additionalInstructions: c.additionalInstructions, whatToBring: c.whatToBring,
      },
      confirmationDeadline: c.confirmationDeadline, deadlineText: formatLetterDate(c.confirmationDeadline), open: this.isOpen(inv), publishedAt: inv.publishedAt,
      /** The signed parental release form (owner 2026-12-12): uploaded or not (the school may open it too). */
      parentalForm: { uploaded: !!inv.consentFile, uploadedAt: inv.consentFile ? inv.consentUploadedAt : null, fileName: inv.consentFile?.originalName ?? null },
      answer: inv.response === 'PENDING' ? null : {
        response: inv.response, arrivalDate: inv.arrivalDate, arrivalTime: inv.arrivalTime, arrivalPeriod: inv.arrivalPeriod, respondedAt: inv.respondedAt,
        declineReason: inv.declineReason,
        ...(opts.withContacts && { guardianName: inv.guardianName, guardianPhone: inv.guardianPhone, contactPhone: inv.contactPhone, notes: inv.notes }),
      },
    };
  }

  private async letterOf(inv: Inv) {
    const f = inv.values as unknown as FrozenLetter;
    return { pdf: await this.letters.pdf(f.letter, f.subject), fileName: `${(inv.referenceNumber ?? 'camp-invitation').replace(/[^\w.-]+/g, '-')}.pdf` };
  }

  // ── Students ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The student's published invitations, newest first. */
  async mine(studentId: string) {
    const rows = await this.prisma.campInvitation.findMany({ where: { studentId, status: 'PUBLISHED' }, include: INCLUDE, orderBy: { publishedAt: 'desc' } });
    return rows.map((r) => this.present(r, { withContacts: true }));
  }

  /** Only the student's own published invitation; anyone else's is indistinguishable from a missing one. */
  private async own(studentId: string, id: string): Promise<Inv> {
    const inv = await this.prisma.campInvitation.findFirst({ where: { id, studentId, status: 'PUBLISHED' }, include: INCLUDE });
    if (!inv) throw new NotFoundException('Invitation not found.');
    return inv;
  }

  async one(studentId: string, id: string) {
    return this.present(await this.own(studentId, id), { withContacts: true });
  }

  async minePdf(studentId: string, id: string) {
    return this.letterOf(await this.own(studentId, id));
  }

  /**
   * The student's answer, until the deadline (the latest counts; each is counted and audited). Then: the publisher is
   * notified in the LMS, the student receives a confirmation e-mail, and "I will attend" confirms the student's selected
   * paper in that subject when there is one (a later decline undoes only what this invitation did).
   */
  async answer(studentId: string, id: string, input: ResponseInput) {
    const inv = await this.own(studentId, id);
    if (!this.isOpen(inv)) throw new AppError(HttpStatus.CONFLICT, 'RESPONSES_CLOSED', 'The confirmation deadline has passed. Please contact the organisers.');
    const problems = responseProblems(input, inv.camp);
    if (problems.length) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_RESPONSE', input.attending
        ? "Give your expected arrival date and time, and your parent's or guardian's name and phone number."
        : 'Please tell us why you cannot attend.', { problems });
    }
    const data = answerData(input, inv.camp.arrivalMode);
    const brand = await this.mailer.brand();
    const arrival = data.response === 'ATTENDING' ? [data.arrivalDate, data.arrivalTime ?? data.arrivalPeriod].filter(Boolean).join(', ') : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.campInvitation.update({ where: { id }, data: { ...data, respondedAt: new Date(), responseCount: { increment: 1 } } });
      // The publisher is told in the LMS (in-app); the student receives a confirmation e-mail.
      if (inv.publishedById) {
        const publisher = await tx.user.findUnique({ where: { id: inv.publishedById }, select: { id: true, role: true, isActive: true } });
        if (publisher?.isActive) {
          await tx.notification.create({
            data: {
              userId: publisher.id, category: 'RESULTS', type: CAMP_RESPONSE_NOTIFICATION,
              title: `${personName(inv.student)} ${data.response === 'ATTENDING' ? 'will attend' : 'will not attend'} the ${inv.camp.campName}`,
              body: data.response === 'ATTENDING' ? `Expected arrival: ${arrival}.` : 'The student gave a reason for not attending.',
              data: { invitationId: id, campId: inv.campId },
              link: ['ADMIN', 'SUPER_ADMIN'].includes(publisher.role) ? '/admin/camp-invitations' : '/mentor/camp-invitations',
            },
          });
        }
      }
      if (isUsableEmail(inv.student.email) && inv.student.isActive) {
        const m = this.mailer.studentConfirmation({ firstName: inv.student.firstName, campName: inv.camp.campName, attending: data.response === 'ATTENDING', arrival, link: this.letters.studentLink(id) });
        await this.mailer.queue(tx, brand, { campId: inv.campId, kind: 'STUDENT_CONFIRMATION', recipient: inv.student.email!, recipientId: studentId, invitationId: id, createdById: studentId, subject: m.subject, content: m.content });
      }
    });

    // The camp selection of the student's selected paper in this subject, when there is one.
    let selection: 'CONFIRMED' | 'SELECTED' | 'UNCHANGED' = 'UNCHANGED';
    if (inv.submissionId) {
      const actor = { userId: studentId, role: 'STUDENT', via: 'LMS' as const, label: 'Student (camp invitation answer)' };
      const current = await this.prisma.submissionCampSelection.findUnique({ where: { submissionId: inv.submissionId }, select: { status: true } });
      if (data.response === 'ATTENDING' && current?.status === 'SELECTED') {
        const r = await this.campSelection.apply(inv.submissionId, { status: 'CONFIRMED' }, null, actor);
        if (r.outcome === 'APPLIED') { selection = 'CONFIRMED'; await this.prisma.campInvitation.update({ where: { id }, data: { confirmedSelection: true } }); }
      } else if (data.response === 'DECLINED' && inv.confirmedSelection && current?.status === 'CONFIRMED') {
        const r = await this.campSelection.apply(inv.submissionId, { status: 'SELECTED' }, null, actor);
        if (r.outcome === 'APPLIED') selection = 'SELECTED';
        await this.prisma.campInvitation.update({ where: { id }, data: { confirmedSelection: false } });
      }
      if (selection !== 'UNCHANGED') {
        const s = await this.prisma.testSubmission.findUnique({ where: { id: inv.submissionId }, select: { testId: true } });
        if (s) await this.prisma.googleSheet.updateMany({ where: { testId: s.testId, status: 'ACTIVE' }, data: { dirtyAt: new Date() } });
      }
    }
    await this.audit.log({
      actorId: studentId, actorRole: 'STUDENT', action: 'CAMP_INVITATION_ANSWERED', entity: 'CampInvitation', entityId: id,
      metadata: { response: data.response, referenceNumber: inv.referenceNumber, campSelection: selection },
    });
    return this.one(studentId, id);
  }

  // ── The parental release form (owner 2026-12-12) ───────────────────────────────────────────────────────────────

  /** The blank form for the student's invitation (their name, the camp's name and campsite), to print and sign. */
  async mineConsentBlank(studentId: string, id: string) {
    const inv = await this.own(studentId, id);
    const f = inv.values as unknown as FrozenLetter;
    return { pdf: await this.letters.consentPdf(f.letter), fileName: consentFileName(f.letter.student.name) };
  }

  /**
   * The student uploads the form their parent signed (a PDF or a photo), until the deadline; a new upload replaces the
   * earlier one (removed by the nightly clean-up). "I will attend" does not need it (owner: confirm now, upload later).
   */
  async uploadConsent(studentId: string, id: string, file: Express.Multer.File | undefined) {
    const inv = await this.own(studentId, id);
    if (!this.isOpen(inv)) throw new AppError(HttpStatus.CONFLICT, 'RESPONSES_CLOSED', 'The confirmation deadline has passed. Please send the signed form to the organisers.');
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'FILE_REQUIRED', 'Choose the signed form (a PDF or a clear photo) and upload it again.');
    const stored = await this.storage.store(file, 'CAMP_CONSENT_FORM', studentId);
    await this.prisma.campInvitation.update({ where: { id }, data: { consentFileId: stored.id, consentUploadedAt: new Date() } });
    await this.audit.log({
      actorId: studentId, actorRole: 'STUDENT', action: inv.consentFileId ? 'CAMP_CONSENT_FORM_REPLACED' : 'CAMP_CONSENT_FORM_UPLOADED',
      entity: 'CampInvitation', entityId: id, metadata: { fileId: stored.id, size: stored.size, type: stored.mimeType, previousFileId: inv.consentFileId ?? null },
    });
    return this.one(studentId, id);
  }

  private async sendConsent(inv: Inv, res: Response) {
    if (!inv.consentFile) throw new AppError(HttpStatus.NOT_FOUND, 'NO_PARENTAL_FORM', 'The signed parental release form has not been uploaded yet.');
    const ext = inv.consentFile.originalName.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? '';
    const name = consentFileName(personName(inv.student)).replace(/\.pdf$/, ext ? `_signed${ext}` : '_signed');
    await this.storage.send(res, { ...inv.consentFile, originalName: name }, { download: true });
  }

  /** The student's own uploaded form. */
  async mineConsent(studentId: string, id: string, res: Response) {
    return this.sendConsent(await this.own(studentId, id), res);
  }

  /** A school representative opens a form of their own school's student (owner 2026-12-12: staff and the school). */
  async schoolConsent(teacher: CallerCtx, id: string, res: Response) {
    const inv = await this.schoolInvitation(teacher, id);
    await this.sendConsent(inv, res);
    await this.audit.log({ actorId: teacher.id, actorRole: teacher.role, action: 'CAMP_CONSENT_FORM_VIEWED', entity: 'CampInvitation', entityId: id, metadata: { via: 'SCHOOL' } });
  }

  /** A form opened from a December Camp report it belongs to (owner 2026-12-26; access checked by the report). */
  async reportConsent(caller: CallerCtx, id: string, reportId: string, res: Response) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, include: INCLUDE });
    if (!inv) throw new NotFoundException('Invitation not found.');
    await this.sendConsent(inv, res);
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_CONSENT_FORM_VIEWED', entity: 'CampInvitation', entityId: id, metadata: { via: 'REPORT', reportId } });
  }

  /** ROF staff with camp access open any uploaded form. */
  async staffConsent(caller: CallerCtx, id: string, res: Response) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, include: INCLUDE });
    if (!inv) throw new NotFoundException('Invitation not found.');
    await this.sendConsent(inv, res);
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_CONSENT_FORM_VIEWED', entity: 'CampInvitation', entityId: id, metadata: { via: 'STAFF' } });
  }

  // ── School representatives (Teachers of the school) ────────────────────────────────────────────────────────────

  /** The schools a Teacher represents: their active school assignments. */
  private async schoolsOf(teacherId: string): Promise<{ id: string; name: string }[]> {
    const rows = await this.prisma.teacherSchoolAssignment.findMany({
      where: { teacherId, isActive: true, teacher: { isActive: true, role: 'TEACHER' } },
      select: { school: { select: { id: true, name: true } } },
    });
    return rows.map((r) => r.school);
  }

  /** The selected students of the teacher's schools (published invitations), with their camps and answers. */
  async school(teacher: CallerCtx, q: { campId?: string }) {
    const schools = await this.schoolsOf(teacher.id);
    if (!schools.length) return { schools: [], camps: [], invitations: [] };
    const rows = await this.prisma.campInvitation.findMany({
      where: { schoolId: { in: schools.map((s) => s.id) }, status: 'PUBLISHED', ...(q.campId && { campId: q.campId }) },
      include: INCLUDE,
      orderBy: [{ school: { name: 'asc' } }, { student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
    });
    const camps = new Map(rows.map((r) => [r.campId, { id: r.campId, name: r.camp.campName, deadlineText: formatLetterDate(r.camp.confirmationDeadline), open: this.isOpen(r) }]));
    return {
      schools,
      camps: [...camps.values()],
      // The school sees the answer and the expected arrival, never the family's phone numbers or notes.
      invitations: rows.map((r) => ({ ...this.present(r, { withContacts: false }), schoolId: r.schoolId, reminderCount: r.reminderCount, lastReminderAt: r.lastReminderAt })),
    };
  }

  /** One of the teacher's schools' published invitations (else a 404). */
  private async schoolInvitation(teacher: CallerCtx, id: string): Promise<Inv> {
    const schools = await this.schoolsOf(teacher.id);
    const inv = await this.prisma.campInvitation.findFirst({ where: { id, status: 'PUBLISHED', schoolId: { in: schools.map((s) => s.id) } }, include: INCLUDE });
    if (!inv) throw new NotFoundException('Invitation not found.');
    return inv;
  }

  async schoolPdf(teacher: CallerCtx, id: string) {
    return this.letterOf(await this.schoolInvitation(teacher, id));
  }

  /** Remind the teacher's students of a camp who have not answered (each at most once in 20 hours). */
  async schoolRemind(teacher: CallerCtx, campId: string) {
    const schools = await this.schoolsOf(teacher.id);
    if (!schools.length) throw new AppError(HttpStatus.FORBIDDEN, 'NO_SCHOOL', 'You do not represent a school.');
    let reminded = 0;
    let skipped = 0;
    for (const s of schools) {
      const has = await this.prisma.campInvitation.count({ where: { campId, schoolId: s.id, status: 'PUBLISHED' } });
      if (!has) continue;
      const r = await this.admin.remindStudents({ campId, schoolId: s.id }, teacher, true);
      reminded += r.reminded;
      skipped += r.skipped;
    }
    return { reminded, skipped };
  }
}
