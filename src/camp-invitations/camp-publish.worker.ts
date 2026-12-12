/**
 * CampPublishWorker — publishes queued camp invitations in the background (owner 2026-12-11, §11: "Avoid sending all
 * e-mails synchronously in a single HTTP request").
 *
 *  1. Invitations: each QUEUED invitation is claimed with FOR UPDATE SKIP LOCKED (several API instances may run this),
 *     then in ONE transaction: its reference number, its letter frozen, PUBLISHED, the student's e-mail queued in the
 *     outbox and the in-app notification. A crash leaves it QUEUED (nothing half-done) and the next tick takes it again.
 *  2. Schools (unless the administrator chose to notify them later): when a publication has no QUEUED invitation
 *     left, one consolidated e-mail per school and recipient with the school's letter and every one of its students'
 *     letters attached (above 30 students, the letters over several numbered e-mails: owner 2026-12-11), each
 *     school in its own transaction (one school's problem never stops the others); the database refuses a second e-mail
 *     of the same publication, school and recipient, so a retried run never sends twice.
 *
 *
 * (Notices have their own background queueing: CampNoticesService.tick.)
 * The outbox (EmailWorker) then sends, retries and records failures; administrators retry failed e-mails.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatLetterDate, isUsableEmail, referenceNumber, subjectName } from './camp-invitations.rules.js';
import { CampLettersService } from './camp-letters.service.js';
import { CampMailerService, letterParts, type SchoolStudentLine } from './camp-mailer.service.js';

export const CAMP_INVITATION_NOTIFICATION = 'camp.invitation.sent';
/** Invitations published per tick (the rest wait for the next one, 5 s later). */
const PER_TICK = 200;

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();

@Injectable()
export class CampPublishWorker {
  private readonly logger = new Logger(CampPublishWorker.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly letters: CampLettersService,
    private readonly mailer: CampMailerService,
  ) {}

  @Interval('camp-publications', 5_000)
  async tick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.running) return;
    this.running = true;
    try {
      await this.drain(PER_TICK);
    } catch (err) {
      this.logger.error(`Camp publication failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Publish up to `max` queued invitations, then finish the publications that are complete. Returns how many. */
  async drain(max = Number.POSITIVE_INFINITY): Promise<number> {
    let done = 0;
    while (done < max && (await this.publishOne())) done += 1;
    await this.finishPublications();
    return done;
  }

  /** Claim and publish one queued invitation; false when none is left. */
  private async publishOne(): Promise<boolean> {
    const brand = await this.mailer.brand();
    const template = await this.letters.currentTemplate();
    return this.prisma.$transaction(async (tx) => {
      const [claimed] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "CampInvitation" WHERE "status" = 'QUEUED' ORDER BY "assignedAt", "id" LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!claimed) return false;
      const inv = await tx.campInvitation.findUniqueOrThrow({
        where: { id: claimed.id },
        include: {
          camp: true, discipline: { select: { code: true, name: true } }, school: { select: { name: true, district: true } },
          student: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
          publication: { select: { createdById: true } },
        },
      });
      const camp = inv.camp;
      // Reference numbers: one sequence per prefix and year across every camp, one publisher at a time.
      const base = `${camp.referencePrefix.replace(/\/+$/, '')}/${camp.year}/`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`camp-reference:${base}`})::bigint)`;
      const [{ last }] = await tx.$queryRaw<{ last: number | null }[]>`
        SELECT MAX(NULLIF(regexp_replace("referenceNumber", '^.*/', ''), '')::int) AS "last"
        FROM "CampInvitation" WHERE "referenceNumber" IS NOT NULL AND starts_with("referenceNumber", ${base})
          AND regexp_replace("referenceNumber", '^.*/', '') ~ '^[0-9]+$'`;
      const reference = referenceNumber(camp.referencePrefix, camp.year, inv.discipline.code, Number(last ?? 0) + 1);
      const subject = subjectName(inv.discipline.name);
      const frozen = await this.letters.build({
        camp, subjectName: subject, student: inv.student, school: inv.school, reference, invitationId: inv.id, template,
      });
      const email = isUsableEmail(inv.student.email) && inv.student.isActive ? inv.student.email : null;
      const publishedById = inv.publication?.createdById ?? null;
      await tx.campInvitation.update({
        where: { id: inv.id },
        data: {
          status: 'PUBLISHED', referenceNumber: reference, publishedAt: new Date(), publishedById, studentEmail: email,
          templateSubject: template.subject, templateBody: template.body, values: frozen as unknown as Prisma.InputJsonValue,
        },
      });
      if (email) {
        const m = this.mailer.studentInvitation({
          firstName: inv.student.firstName, subject: frozen.subject, campName: camp.campName, campSubject: subject, dates: camp.campDates,
          venue: camp.venue, deadline: formatLetterDate(camp.confirmationDeadline), link: this.letters.studentLink(inv.id),
        });
        await this.mailer.queue(tx, brand, {
          campId: camp.id, kind: 'STUDENT_INVITATION', recipient: email, recipientId: inv.student.id, invitationId: inv.id,
          publicationId: inv.publicationId, createdById: publishedById, subject: m.subject, content: m.content,
        });
      }
      await tx.notification.create({
        data: {
          userId: inv.student.id, category: 'RESULTS', type: CAMP_INVITATION_NOTIFICATION,
          title: `You are invited to the ${camp.campName}`,
          body: `Congratulations! Open your invitation to read your official letter and confirm your attendance and arrival before ${formatLetterDate(camp.confirmationDeadline)}.`,
          data: { invitationId: inv.id, referenceNumber: reference },
          link: `/student/camp-confirmation/${inv.id}`,
        },
      });
      if (inv.publicationId) await tx.campPublication.update({ where: { id: inv.publicationId }, data: { processed: { increment: 1 } } });
      await this.audit.log({
        actorId: publishedById, action: 'CAMP_INVITATION_SENT', entity: 'CampInvitation', entityId: inv.id,
        metadata: { studentId: inv.student.id, campId: camp.id, subject: inv.discipline.code, referenceNumber: reference, emailed: !!email },
      }, tx);
      return true;
    }, { timeout: 30_000 });
  }

  /** The complete publications: one consolidated e-mail per school and recipient, then finished. */
  private async finishPublications() {
    const open = await this.prisma.campPublication.findMany({ where: { finishedAt: null }, select: { id: true } });
    for (const { id } of open) {
      const queued = await this.prisma.campInvitation.count({ where: { publicationId: id, status: 'QUEUED' } });
      if (queued > 0) continue;
      const pub = await this.prisma.campPublication.findUniqueOrThrow({ where: { id }, include: { camp: true } });
      if (!pub.notifySchools) {
        await this.prisma.campPublication.update({ where: { id }, data: { finishedAt: new Date() } });
        continue;
      }
      const rows = await this.prisma.campInvitation.findMany({
        where: { publicationId: id, status: 'PUBLISHED', schoolId: { not: null } },
        select: { id: true, schoolId: true, student: { select: { firstName: true, lastName: true } }, discipline: { select: { name: true } }, school: { select: { name: true, district: true } } },
        orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
      });
      const bySchool = new Map<string, { name: string; district: string | null; students: (SchoolStudentLine & { id: string })[] }>();
      for (const r of rows) {
        const s = bySchool.get(r.schoolId!) ?? { name: r.school!.name, district: r.school!.district, students: [] };
        s.students.push({ id: r.id, name: personName(r.student), camp: pub.camp.campName, subject: subjectName(r.discipline.name) });
        bySchool.set(r.schoolId!, s);
      }
      const recipients = (pub.schoolRecipients ?? {}) as Record<string, string[]>;
      const brand = await this.mailer.brand();
      let failed = false;
      for (const [schoolId, school] of bySchool) {
        const to = [...new Set((recipients[schoolId] ?? []).filter(isUsableEmail).map((e) => e.trim().toLowerCase()))];
        const schoolLetter = to.length
          ? await this.letters.schoolLetter({ name: school.name, district: school.district }, school.students.map((st) => ({ studentName: st.name, olympiad: st.subject, camp: pub.camp })))
          : null;
        const parts = letterParts(school.students);
        for (const recipient of to) {
          for (const [i, part] of parts.entries()) {
            try {
              await this.prisma.$transaction(async (tx) => {
                const m = i === 0
                  ? this.mailer.schoolInvitation({ schoolName: school.name, students: school.students, deadline: formatLetterDate(pub.camp.confirmationDeadline), parts: parts.length })
                  : this.mailer.schoolLettersPart({ schoolName: school.name, students: part, part: i + 1, parts: parts.length });
                await this.mailer.queue(tx, brand, {
                  campId: pub.campId, kind: 'SCHOOL_INVITATION', recipient, schoolId, publicationId: id, studentCount: school.students.length, part: i + 1,
                  createdById: pub.createdById, subject: m.subject, content: m.content,
                  attach: { ...(i === 0 && schoolLetter && { schoolLetter }), invitationIds: part.map((st) => st.id) },
                });
              });
            } catch (e) {
              // Already queued by an earlier run of this publication (this school, recipient and part): never twice.
              if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
              // Another school is not stopped; this one is tried again at the next tick (the publication stays open).
              failed = true;
              this.logger.error(`School e-mail for publication ${id}, school ${schoolId}: ${(e as Error).message}`);
            }
          }
        }
      }
      if (!failed) await this.prisma.campPublication.update({ where: { id }, data: { finishedAt: new Date() } });
    }
  }
}
