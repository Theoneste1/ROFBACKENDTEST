/**
 * December Camp management (owner 2026-12-06, 2026-12-10, 2026-12-11), for staff.
 *
 *  - campInvitations.manage (Super Administrators and Administrators; chosen people by grant): the camps, the letter
 *    text, corrections of answers (audited: original value, new value, who and when), and who may send.
 *  - campInvitations.send (the same, plus chosen ROF Staff and Head Coaches): select students (every active student,
 *    filtered; one by one or in bulk; several camps per student possible, never twice in one camp), review, preview
 *    the letters, publish (in the background: CampPublishWorker), follow deliveries and answers, resend, retry failed
 *    e-mails, remind students and schools, export.
 *  - Nothing is sent without a person pressing Publish (or Resend / Remind). Personal data (e-mail addresses, phone
 *    numbers) never goes to the audit log.
 */
import { NOT_ARCHIVED } from '../users/not-archived.js';
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { Prisma } from '../generated/prisma/client.js';
import { PermissionOverridesService } from '../permission-overrides/permission-overrides.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { arrivalText, formatLetterDate, isUsableEmail, referenceNumber, responseProblems, subjectName, type ResponseInput } from './camp-invitations.rules.js';
import { CampLettersService, type FrozenLetter } from './camp-letters.service.js';
import { CampMailerService, type SchoolStudentLine } from './camp-mailer.service.js';
import { CampPublishWorker } from './camp-publish.worker.js';

const SEND_PERMISSION = 'campInvitations.send';
/** Select students only (owner 2026-12-27); a sender holds it too. */
const SELECT_PERMISSION = 'campInvitations.select';
const ACCESS_PERMISSION = { SEND: SEND_PERMISSION, SELECT: SELECT_PERMISSION } as const;
const MAX_ASSIGN = 5000;
/** A student or a school is not reminded twice within this time. */
const REMIND_GAP_MS = 20 * 60 * 60 * 1000;

/**
 * A camp's e-mails: those of the camp, and those of every notice covering it (a notice across camps has no single
 * camp on its e-mails; review fix 2026-12-11) — for the history and the retry of a camp.
 */
const campEmailOfCamp = (campId: string): Prisma.CampEmailWhereInput => ({ OR: [{ campId }, { notice: { camps: { some: { campId } } } }] });

export interface CampInput {
  year: number; campName: string; disciplineId?: string | null; campDates: string; venue: string; reportingDate: string; reportingTime: string;
  arrivalMode?: 'EXACT_TIME' | 'PERIODS'; arrivalPeriods?: string[]; departure?: string | null; arrivalInstructions?: string | null; additionalInstructions?: string | null;
  whatToBring?: string[];
  confirmationDeadline: string; referencePrefix?: string; signatoryName?: string | null; signatoryTitle?: string | null;
}

/** The filters of the list of students to select (every active student). */
export interface CandidateQuery {
  campId: string; disciplineId?: string; search?: string; schoolId?: string; district?: string; divisionId?: string; gradeLevel?: string;
  gender?: string; selected?: 'yes' | 'no'; assigned?: 'yes' | 'no'; page?: number; limit?: number;
}

/** The filters of the invitations list and dashboard. */
export interface InvitationQuery {
  campId?: string; schoolId?: string; search?: string; status?: 'ASSIGNED' | 'QUEUED' | 'PUBLISHED'; response?: 'PENDING' | 'ATTENDING' | 'DECLINED';
  delivery?: 'FAILED' | 'PENDING' | 'SENT' | 'NONE'; page?: number; limit?: number;
  /** The signed parental release form (owner 2026-12-12): uploaded, or not yet (sent invitations only). */
  parentalForm?: 'UPLOADED' | 'MISSING';
}

type Coordinator = { name: string; email: string | null };

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();
const clean = (s: string | null | undefined, max: number) => (s?.replace(/\p{Cc}/gu, ' ').trim().slice(0, max) || null);

@Injectable()
export class CampInvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly overrides: PermissionOverridesService,
    private readonly letters: CampLettersService,
    private readonly mailer: CampMailerService,
    readonly worker: CampPublishWorker,
  ) {}

  // ── Camps (campInvitations.manage; listed for senders) ─────────────────────────────────────────────────────────

  /** Every camp, newest first, with its subject and counts. */
  async camps() {
    const camps = await this.prisma.camp.findMany({ orderBy: [{ year: 'desc' }, { createdAt: 'desc' }], include: { discipline: { select: { id: true, name: true } } } });
    const counts = await this.prisma.campInvitation.groupBy({ by: ['campId', 'status', 'response'], _count: { _all: true } });
    return camps.map((c) => {
      const mine = counts.filter((x) => x.campId === c.id);
      const n = (f: (x: (typeof mine)[number]) => boolean) => mine.filter(f).reduce((s, x) => s + x._count._all, 0);
      return {
        ...c, subject: c.discipline ? subjectName(c.discipline.name) : null, discipline: undefined,
        open: c.confirmationDeadline.getTime() > Date.now(),
        selected: n(() => true), assigned: n((x) => x.status === 'ASSIGNED'), published: n((x) => x.status === 'PUBLISHED'),
        attending: n((x) => x.response === 'ATTENDING'), declined: n((x) => x.response === 'DECLINED'),
      };
    });
  }

  private async campData(input: CampInput, caller: CallerCtx) {
    const deadline = new Date(input.confirmationDeadline);
    if (Number.isNaN(deadline.getTime())) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP', 'The confirmation deadline is not a valid date.');
    if (input.disciplineId && !(await this.prisma.discipline.findUnique({ where: { id: input.disciplineId }, select: { id: true } }))) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP', 'This subject does not exist.');
    }
    const periods = [...new Set((input.arrivalPeriods ?? []).map((p) => p.replace(/\p{Cc}/gu, ' ').trim()).filter(Boolean))].slice(0, 12);
    const mode = input.arrivalMode ?? 'EXACT_TIME';
    if (mode === 'PERIODS' && periods.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP', 'Give at least one arrival period.');
    const data = {
      year: input.year, campName: input.campName.trim(), disciplineId: input.disciplineId ?? null, campDates: input.campDates.trim(), venue: input.venue.trim(),
      reportingDate: input.reportingDate.trim(), reportingTime: input.reportingTime.trim(), arrivalMode: mode, arrivalPeriods: periods,
      departure: clean(input.departure, 200), arrivalInstructions: clean(input.arrivalInstructions, 2000), additionalInstructions: clean(input.additionalInstructions, 2000),
      whatToBring: (input.whatToBring ?? []).map((x) => x.replace(/\p{Cc}/gu, ' ').trim()).filter(Boolean).slice(0, 20),
      confirmationDeadline: deadline, referencePrefix: (input.referencePrefix?.trim() || 'ROF/CAMP').replace(/\/+$/, ''),
      signatoryName: clean(input.signatoryName, 120), signatoryTitle: clean(input.signatoryTitle, 120), updatedById: caller.id,
    };
    if (!data.campName || !data.campDates || !data.venue || !data.reportingDate || (mode === 'EXACT_TIME' && !data.reportingTime)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CAMP', 'Fill in every camp detail.');
    }
    return data;
  }

  async createCamp(input: CampInput, caller: CallerCtx) {
    const data = await this.campData(input, caller);
    return this.prisma.$transaction(async (tx) => {
      const camp = await tx.camp.create({ data: { ...data, createdById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_DETAILS_UPDATED', entity: 'Camp', entityId: camp.id, metadata: { created: true, campName: camp.campName, year: camp.year } }, tx);
      return camp;
    });
  }

  /**
   * Change a camp: letters not yet published follow the new details; published letters keep theirs. Its subject can
   * change only while nobody is assigned to it (the assignments carry the subject).
   */
  async saveCamp(campId: string, input: CampInput, caller: CallerCtx) {
    const data = await this.campData(input, caller);
    const before = await this.prisma.camp.findUnique({ where: { id: campId }, select: { disciplineId: true, _count: { select: { invitations: true } } } });
    if (!before) throw new NotFoundException('Camp not found.');
    if ((before.disciplineId ?? null) !== data.disciplineId && before._count.invitations > 0) {
      throw new AppError(HttpStatus.CONFLICT, 'CAMP_HAS_INVITATIONS', "Students are assigned to this camp: its subject cannot change.");
    }
    return this.prisma.$transaction(async (tx) => {
      const camp = await tx.camp.update({ where: { id: campId }, data });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_DETAILS_UPDATED', entity: 'Camp', entityId: camp.id, metadata: { campName: camp.campName, year: camp.year } }, tx);
      return camp;
    });
  }

  /** Delete a camp nobody is assigned to (assignments and letters are records). */
  async deleteCamp(campId: string, caller: CallerCtx) {
    const camp = await this.prisma.camp.findUnique({ where: { id: campId }, select: { id: true, campName: true, _count: { select: { invitations: true } } } });
    if (!camp) throw new NotFoundException('Camp not found.');
    if (camp._count.invitations > 0) throw new AppError(HttpStatus.CONFLICT, 'CAMP_HAS_INVITATIONS', 'Students are assigned to this camp: it cannot be deleted.');
    await this.prisma.$transaction(async (tx) => {
      await tx.camp.delete({ where: { id: campId } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_DETAILS_UPDATED', entity: 'Camp', entityId: campId, metadata: { deleted: true, campName: camp.campName } }, tx);
    });
    return { deleted: true };
  }

  /** A sample letter for a camp and a subject (the current template or a draft). */
  async samplePdf(campId: string | undefined, disciplineId: string | undefined, draft?: { subject?: string; body?: string }) {
    const camp = campId ? await this.requireCamp(campId) : await this.prisma.camp.findFirst({ orderBy: { createdAt: 'desc' } });
    const d = disciplineId ? await this.prisma.discipline.findUnique({ where: { id: disciplineId } }) : camp?.disciplineId ? await this.prisma.discipline.findUnique({ where: { id: camp.disciplineId } }) : await this.prisma.discipline.findFirst({ orderBy: { name: 'asc' } });
    const sample = camp ?? {
      campName: 'Physics December Camp 2026', year: new Date().getFullYear(), campDates: '(camp dates)', venue: '(venue)', reportingDate: '(arrival date)',
      reportingTime: '(arrival time)', arrivalMode: 'EXACT_TIME' as const, arrivalPeriods: [], departure: null, arrivalInstructions: null, additionalInstructions: null, whatToBring: [],
      confirmationDeadline: new Date(Date.now() + 7 * 86_400_000), signatoryName: null, signatoryTitle: null,
    };
    return this.letters.samplePdf(sample, subjectName(d?.name ?? 'Physics'), draft);
  }

  // ── Who may send (campInvitations.manage) ──────────────────────────────────────────────────────────────────────

  async senders() {
    const now = new Date();
    const rows = await this.prisma.userPermissionOverride.findMany({
      where: { permission: { in: [SEND_PERMISSION, SELECT_PERMISSION] }, effect: 'GRANT', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { id: true, permission: true, reason: true, expiresAt: true, createdAt: true, user: { select: { id: true, firstName: true, lastName: true, username: true, role: true } }, createdBy: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({ overrideId: r.id, access: r.permission === SELECT_PERMISSION ? 'SELECT' as const : 'SEND' as const, user: r.user, reason: r.reason, expiresAt: r.expiresAt, grantedAt: r.createdAt, grantedBy: r.createdBy ? personName(r.createdBy) : null }));
  }

  async grantSender(userId: string, reason: string, expiresAt: string | undefined, caller: CallerCtx, access: 'SEND' | 'SELECT' = 'SEND') {
    await this.overrides.create(userId, { permission: ACCESS_PERMISSION[access], effect: 'GRANT', reason, ...(expiresAt && { expiresAt }) } as never, caller);
    return this.senders();
  }

  async revokeSender(overrideId: string, caller: CallerCtx) {
    const o = await this.prisma.userPermissionOverride.findFirst({ where: { id: overrideId, permission: { in: [SEND_PERMISSION, SELECT_PERMISSION] }, effect: 'GRANT' }, select: { userId: true } });
    if (!o) throw new NotFoundException('This sending access does not exist.');
    await this.overrides.revoke(o.userId, overrideId, caller);
    return this.senders();
  }

  // ── Selecting the campers (campInvitations.send) ───────────────────────────────────────────────────────────────

  /** What a sender chooses from: the camps, the subjects, the schools with students, the levels. */
  async options() {
    const [camps, subjects, divisions] = await Promise.all([
      this.camps(),
      this.prisma.discipline.findMany({ orderBy: { name: 'asc' }, select: { id: true, code: true, name: true } }),
      this.prisma.division.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    ]);
    return { camps, subjects: subjects.map((d) => ({ ...d, subject: subjectName(d.name) })), levels: divisions };
  }

  /** Schools whose name matches (for the school filter): only schools with active students. */
  async schools(search: string) {
    const q = search.trim();
    return this.prisma.school.findMany({
      where: { students: { some: { role: 'STUDENT', isActive: true } }, ...(q && { name: { contains: q, mode: 'insensitive' } }) },
      select: { id: true, name: true, district: true }, orderBy: { name: 'asc' }, take: 20,
    });
  }

  private async requireCamp(campId: string) {
    const camp = await this.prisma.camp.findUnique({ where: { id: campId } });
    if (!camp) throw new NotFoundException('Camp not found.');
    return camp;
  }

  private candidateWhere(q: CandidateQuery, campId: string): Prisma.UserWhereInput {
    const selectedPaper: Prisma.TestSubmissionListRelationFilter = {
      some: { campSelection: { status: { in: ['SELECTED', 'CONFIRMED'] } }, ...(q.disciplineId && { test: { disciplineId: q.disciplineId } }) },
    };
    const search = q.search?.trim();
    return {
      role: 'STUDENT', isActive: true,
      ...(q.schoolId && { schoolId: q.schoolId }),
      ...(q.district && { school: { district: { equals: q.district, mode: 'insensitive' } } }),
      ...(q.divisionId && { divisionId: q.divisionId }),
      ...(q.gradeLevel && { gradeLevel: q.gradeLevel as Prisma.EnumGradeLevelNullableFilter['equals'] }),
      ...(q.gender && { gender: q.gender as Prisma.EnumGenderNullableFilter['equals'] }),
      ...(q.selected === 'yes' && { testSubmissions: selectedPaper }),
      ...(q.selected === 'no' && { NOT: { testSubmissions: selectedPaper } }),
      ...(q.assigned === 'yes' && { campInvitations: { some: { campId } } }),
      ...(q.assigned === 'no' && { campInvitations: { none: { campId } } }),
      ...(search && {
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } }, { lastName: { contains: search, mode: 'insensitive' } },
          { username: { contains: search, mode: 'insensitive' } }, { school: { name: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };
  }

  /** Every active student, filtered, a page at a time: school, level, reachability, selected papers, this camp's assignment. */
  async candidates(q: CandidateQuery) {
    const camp = await this.requireCamp(q.campId);
    const where = this.candidateWhere(q, camp.id);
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
            select: { campSelection: { select: { status: true } }, test: { select: { title: true, disciplineId: true, discipline: { select: { name: true } } } } },
          },
          campInvitations: { select: { id: true, campId: true, status: true, response: true, discipline: { select: { name: true } }, camp: { select: { campName: true } } } },
        },
      }),
    ]);
    return {
      camp: { ...camp, open: camp.confirmationDeadline.getTime() > Date.now() },
      page, limit, total,
      students: students.map((st) => {
        const here = st.campInvitations.find((i) => i.campId === camp.id);
        return {
          studentId: st.id, name: personName(st), username: st.username, gender: st.gender, gradeLevel: st.gradeLevel, level: st.division?.name ?? null,
          schoolId: st.school?.id ?? null, schoolName: st.school?.name ?? null, district: st.school?.district ?? null, hasEmail: isUsableEmail(st.email),
          selectedPapers: st.testSubmissions.map((s) => ({ test: s.test.title, subject: subjectName(s.test.discipline.name), status: s.campSelection!.status })),
          thisCamp: here ? { id: here.id, status: here.status, response: here.response, subject: subjectName(here.discipline.name) } : null,
          otherCamps: st.campInvitations.filter((i) => i.campId !== camp.id).map((i) => i.camp.campName),
        };
      }),
    };
  }

  /** The ids of every student matching the filters ("select all eligible students of a school"), at most 5,000. */
  async candidateIds(q: CandidateQuery) {
    const camp = await this.requireCamp(q.campId);
    const rows = await this.prisma.user.findMany({ where: this.candidateWhere(q, camp.id), select: { id: true }, take: MAX_ASSIGN + 1, orderBy: { id: 'asc' } });
    return { ids: rows.slice(0, MAX_ASSIGN).map((r) => r.id), truncated: rows.length > MAX_ASSIGN };
  }

  /**
   * Assign students to a camp for a subject (the camp's own subject when it has one): draft invitations, nothing sent.
   * A student already in the camp is skipped; only active students are assigned. Each keeps the school they had.
   */
  async assign(campId: string, disciplineId: string | undefined, studentIds: string[], caller: CallerCtx) {
    const camp = await this.requireCamp(campId);
    const subjectId = camp.disciplineId ?? disciplineId;
    if (!subjectId) throw new AppError(HttpStatus.BAD_REQUEST, 'SUBJECT_REQUIRED', 'Choose the subject of these campers (this camp is for every subject).');
    if (camp.disciplineId && disciplineId && disciplineId !== camp.disciplineId) throw new AppError(HttpStatus.BAD_REQUEST, 'SUBJECT_MISMATCH', "This camp is for one subject: its campers have the camp's subject.");
    if (!(await this.prisma.discipline.findUnique({ where: { id: subjectId }, select: { id: true } }))) throw new NotFoundException('Subject not found.');
    const ids = [...new Set(studentIds)];
    if (!ids.length || ids.length > MAX_ASSIGN) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SELECTION', `Choose between 1 and ${MAX_ASSIGN} students.`);
    const students = await this.prisma.user.findMany({
      where: { id: { in: ids }, role: 'STUDENT', isActive: true },
      select: { id: true, schoolId: true, testSubmissions: { where: { test: { disciplineId: subjectId }, campSelection: { status: { in: ['SELECTED', 'CONFIRMED'] } } }, select: { id: true }, take: 1, orderBy: { createdAt: 'asc' } } },
    });
    const { count } = await this.prisma.campInvitation.createMany({
      data: students.map((s) => ({ studentId: s.id, campId, disciplineId: subjectId, schoolId: s.schoolId, submissionId: s.testSubmissions[0]?.id ?? null, assignedById: caller.id })),
      skipDuplicates: true,
    });
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_STUDENTS_ASSIGNED', entity: 'Camp', entityId: campId, metadata: { requested: ids.length, assigned: count, subjectId } });
    return { assigned: count, alreadyInCamp: students.length - count, notStudents: ids.length - students.length };
  }

  /** Take a student out of a camp before publication (a published invitation is a record: never removed). */
  async unassign(id: string, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, select: { status: true, campId: true, studentId: true } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    if (inv.status !== 'ASSIGNED') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_PUBLISHED', 'This invitation is already being sent or sent: it cannot be removed.');
    await this.prisma.$transaction(async (tx) => {
      await tx.campInvitation.delete({ where: { id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_UPDATED', entity: 'CampInvitation', entityId: id, metadata: { unassigned: true, campId: inv.campId, studentId: inv.studentId } }, tx);
    });
    return { removed: true };
  }

  /** A camper's stream (any time) and, before publication, subject (camps for every subject only). */
  async updateInvitation(id: string, input: { stream?: string | null; disciplineId?: string }, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, include: { camp: { select: { disciplineId: true } } } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    const data: Prisma.CampInvitationUpdateInput = {};
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (input.stream !== undefined) {
      const stream = clean(input.stream, 60);
      data.stream = stream;
      changes.stream = { from: inv.stream, to: stream };
    }
    if (input.disciplineId && input.disciplineId !== inv.disciplineId) {
      if (inv.status !== 'ASSIGNED') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_PUBLISHED', 'The subject of a sent invitation cannot change.');
      if (inv.camp.disciplineId) throw new AppError(HttpStatus.BAD_REQUEST, 'SUBJECT_MISMATCH', "This camp is for one subject: its campers have the camp's subject.");
      if (!(await this.prisma.discipline.findUnique({ where: { id: input.disciplineId }, select: { id: true } }))) throw new NotFoundException('Subject not found.');
      data.discipline = { connect: { id: input.disciplineId } };
      changes.subject = { from: inv.disciplineId, to: input.disciplineId };
    }
    if (!Object.keys(changes).length) return { id, stream: inv.stream };
    const saved = await this.prisma.$transaction(async (tx) => {
      const s = await tx.campInvitation.update({ where: { id }, data, select: { id: true, stream: true, disciplineId: true } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_UPDATED', entity: 'CampInvitation', entityId: id, metadata: { changes } }, tx);
      return s;
    });
    return saved;
  }

  /**
   * Move an invitation to another camp of the same year, e.g. from Mathematics to Computing (owner 2026-12-23: "even if
   * it was accepted … and the student would be notified"). The student's answer, arrival and parental form stay. A sent
   * invitation gets the new camp's reference number and letter, and the student is e-mailed the new letter at once.
   */
  async moveInvitation(id: string, input: { campId: string; reason: string }, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({
      where: { id },
      include: {
        camp: true, discipline: { select: { name: true } }, school: { select: { name: true, district: true } },
        student: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
      },
    });
    if (!inv) throw new NotFoundException('Invitation not found.');
    if (inv.status === 'QUEUED') throw new AppError(HttpStatus.CONFLICT, 'BEING_SENT', 'This invitation is being sent right now. Try again in a minute.');
    if (input.campId === inv.campId) throw new AppError(HttpStatus.BAD_REQUEST, 'SAME_CAMP', 'The student is already in this camp. Choose another camp.');
    const target = await this.prisma.camp.findUnique({ where: { id: input.campId }, include: { discipline: { select: { id: true, code: true, name: true } } } });
    if (!target) throw new NotFoundException('Camp not found.');
    if (target.year !== inv.camp.year) throw new AppError(HttpStatus.BAD_REQUEST, 'OTHER_YEAR', `Choose a camp of ${inv.camp.year}.`);
    const already = await this.prisma.campInvitation.findUnique({ where: { studentId_campId: { studentId: inv.studentId, campId: target.id } }, select: { id: true } });
    if (already) throw new AppError(HttpStatus.CONFLICT, 'ALREADY_INVITED', `This student already has an invitation to ${target.campName}. Remove that invitation first, then move this one.`);
    const disciplineId = target.disciplineId ?? inv.disciplineId;
    const discipline = target.discipline ?? (await this.prisma.discipline.findUniqueOrThrow({ where: { id: disciplineId }, select: { id: true, code: true, name: true } }));
    const sent = inv.status === 'PUBLISHED';
    const brand = sent ? await this.mailer.brand() : null;
    const template = sent ? await this.letters.currentTemplate() : null;
    const emailed = sent && isUsableEmail(inv.student.email) && inv.student.isActive;
    const moved = await this.prisma.$transaction(async (tx) => {
      const data: Prisma.CampInvitationUpdateInput = { camp: { connect: { id: target.id } }, discipline: { connect: { id: disciplineId } } };
      let reference = inv.referenceNumber;
      if (sent && template) {
        // The new camp's reference number (one sequence per prefix and year, as when publishing) and letter.
        const base = `${target.referencePrefix.replace(/\/+$/, '')}/${target.year}/`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`camp-reference:${base}`})::bigint)`;
        const [{ last }] = await tx.$queryRaw<{ last: number | null }[]>`
          SELECT MAX(NULLIF(regexp_replace("referenceNumber", '^.*/', ''), '')::int) AS "last"
          FROM "CampInvitation" WHERE "referenceNumber" IS NOT NULL AND starts_with("referenceNumber", ${base})
            AND regexp_replace("referenceNumber", '^.*/', '') ~ '^[0-9]+$'`;
        reference = referenceNumber(target.referencePrefix, target.year, discipline.code, Number(last ?? 0) + 1);
        const frozen = await this.letters.build({ camp: target, subjectName: subjectName(discipline.name), student: inv.student, school: inv.school, reference, invitationId: inv.id, template });
        Object.assign(data, { referenceNumber: reference, templateSubject: template.subject, templateBody: template.body, values: frozen as unknown as Prisma.InputJsonValue });
        if (emailed && brand) {
          const m = this.mailer.studentCampChanged({
            firstName: inv.student.firstName, subject: frozen.subject, fromCamp: inv.camp.campName, fromSubject: subjectName(inv.discipline.name),
            campName: target.campName, campSubject: subjectName(discipline.name), dates: target.campDates, venue: target.venue,
            answered: inv.response !== 'PENDING', link: this.letters.studentLink(inv.id),
          });
          await this.mailer.queue(tx, brand, { campId: target.id, kind: 'STUDENT_RESEND', recipient: inv.student.email!, recipientId: inv.student.id, invitationId: inv.id, createdById: caller.id, subject: m.subject, content: m.content });
          data.resendCount = { increment: 1 };
          data.studentEmail = inv.student.email;
        }
      }
      const s = await tx.campInvitation.update({ where: { id }, data, select: { id: true, campId: true, disciplineId: true, referenceNumber: true } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_MOVED', entity: 'CampInvitation', entityId: id,
        metadata: { reason: input.reason.slice(0, 500), from: { campId: inv.campId, disciplineId: inv.disciplineId, referenceNumber: inv.referenceNumber }, to: { campId: target.id, disciplineId, referenceNumber: reference }, response: inv.response, emailed },
      }, tx);
      return s;
    });
    return { ...moved, campName: target.campName, subject: subjectName(discipline.name), emailed };
  }

  // ── Review and publication (campInvitations.send) ──────────────────────────────────────────────────────────────

  /**
   * The default school recipients (owner 2026-12-12: "automatically bring all the e-mails associated to that school"):
   * the school's Olympiad coordinators in the LMS; the head teacher, the contact person and the Olympiad coordinator of
   * the school's latest competition registration; then every one of the school's own e-mail addresses. Each address
   * once (the first label wins); the sender can still remove or add addresses before publishing.
   */
  async defaultRecipients(schoolIds: string[]): Promise<Map<string, { email: string; label: string }[]>> {
    const ids = [...new Set(schoolIds)];
    const out = new Map<string, { email: string; label: string }[]>();
    if (!ids.length) return out;
    const [coordinators, registrations, schoolEmails] = await Promise.all([this.coordinatorsBySchool(ids), this.registrationContactsBySchool(ids), this.schoolEmailsBySchool(ids)]);
    for (const id of ids) {
      const list: { email: string; label: string }[] = [];
      const add = (email: string | null | undefined, label: string) => {
        const e = email?.trim().toLowerCase();
        if (e && isUsableEmail(e) && !list.some((x) => x.email === e)) list.push({ email: e, label });
      };
      for (const c of coordinators.get(id) ?? []) add(c.email, `${c.name} (Olympiad coordinator)`);
      for (const c of registrations.get(id) ?? []) add(c.email, c.label);
      for (const e of schoolEmails.get(id) ?? []) add(e, "The school's e-mail");
      out.set(id, list);
    }
    return out;
  }

  /** Before publishing: the camp's assigned (unsent) students grouped by school, with the proposed school recipients. */
  async review(campId: string) {
    const camp = await this.requireCamp(campId);
    const rows = await this.prisma.campInvitation.findMany({
      where: { campId, status: 'ASSIGNED' },
      include: { student: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } }, school: { select: { id: true, name: true, district: true } }, discipline: { select: { name: true } } },
      orderBy: [{ school: { name: 'asc' } }, { student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
    });
    const recipients = await this.defaultRecipients(rows.map((r) => r.schoolId).filter((x): x is string => !!x));
    const groups = new Map<string, { schoolId: string | null; schoolName: string; district: string | null; recipients: { email: string; label: string }[]; students: unknown[] }>();
    for (const r of rows) {
      const key = r.schoolId ?? 'none';
      const g = groups.get(key) ?? { schoolId: r.schoolId, schoolName: r.school?.name ?? 'No school', district: r.school?.district ?? null, recipients: r.schoolId ? recipients.get(r.schoolId) ?? [] : [], students: [] };
      g.students.push({ id: r.id, studentId: r.student.id, name: personName(r.student), subject: subjectName(r.discipline.name), stream: r.stream, hasEmail: isUsableEmail(r.student.email) && r.student.isActive });
      groups.set(key, g);
    }
    const list = [...groups.values()];
    return {
      camp: { ...camp, open: camp.confirmationDeadline.getTime() > Date.now() },
      total: rows.length,
      withoutEmail: rows.filter((r) => !isUsableEmail(r.student.email) || !r.student.isActive).length,
      schoolsWithoutRecipient: list.filter((g) => g.schoolId && g.recipients.length === 0).length,
      schools: list,
    };
  }

  /**
   * Publish: the camp's assigned invitations (or the chosen ones) are queued; the publication worker sends them in the
   * background, then one e-mail per school to the recipients chosen here (the school's default ones otherwise).
   */
  async publish(campId: string, invitationIds: string[] | undefined, schoolRecipients: Record<string, string[]> | undefined, caller: CallerCtx, notifySchools = true) {
    const camp = await this.requireCamp(campId);
    if (camp.confirmationDeadline.getTime() <= Date.now()) throw new AppError(HttpStatus.CONFLICT, 'CAMP_NOT_READY', 'The confirmation deadline has passed: update the camp details before publishing.');
    const rows = await this.prisma.campInvitation.findMany({
      where: { campId, status: 'ASSIGNED', ...(invitationIds?.length && { id: { in: invitationIds } }) },
      select: { id: true, schoolId: true },
    });
    if (!rows.length) throw new AppError(HttpStatus.CONFLICT, 'NOTHING_TO_PUBLISH', 'There is no assigned student to publish.');
    const schoolIds = [...new Set(rows.map((r) => r.schoolId).filter((x): x is string => !!x))];
    const defaults = await this.defaultRecipients(schoolIds);
    const recipients: Record<string, string[]> = {};
    for (const id of schoolIds) {
      const chosen = schoolRecipients?.[id];
      const list = (chosen ?? (defaults.get(id) ?? []).map((r) => r.email)).map((e) => e.trim().toLowerCase()).filter(isUsableEmail);
      recipients[id] = [...new Set(list)].slice(0, 10);
    }
    const publication = await this.prisma.$transaction(async (tx) => {
      const pub = await tx.campPublication.create({ data: { campId, createdById: caller.id, total: rows.length, schoolRecipients: recipients, notifySchools } });
      const { count } = await tx.campInvitation.updateMany({ where: { id: { in: rows.map((r) => r.id) }, status: 'ASSIGNED' }, data: { status: 'QUEUED', publicationId: pub.id } });
      if (count !== rows.length) await tx.campPublication.update({ where: { id: pub.id }, data: { total: count } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATIONS_PUBLISHED', entity: 'Camp', entityId: campId, metadata: { publicationId: pub.id, invitations: count, schools: schoolIds.length, notifySchools } }, tx);
      return { ...pub, total: count };
    });
    return publication;
  }

  /** A publication's progress (the page polls it while the worker sends). */
  async publication(id: string) {
    const pub = await this.prisma.campPublication.findUnique({ where: { id } });
    if (!pub) throw new NotFoundException('Publication not found.');
    const schoolEmails = await this.prisma.campEmail.count({ where: { publicationId: id, kind: 'SCHOOL_INVITATION' } });
    return { id: pub.id, campId: pub.campId, total: pub.total, processed: pub.processed, finished: !!pub.finishedAt, finishedAt: pub.finishedAt, schoolEmails, notifySchools: pub.notifySchools };
  }

  // ── Follow-up (campInvitations.send) ───────────────────────────────────────────────────────────────────────────

  /** Delivery status of e-mails, by id. */
  private async deliveryStatuses(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.emailDelivery.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } });
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  private invitationWhere(q: InvitationQuery): Prisma.CampInvitationWhereInput {
    const search = q.search?.trim();
    return {
      // Owner 2026-12-23: an archived account is not listed anywhere (only under Users → Archived).
      student: NOT_ARCHIVED,
      ...(q.campId && { campId: q.campId }),
      ...(q.schoolId && { schoolId: q.schoolId }),
      ...(q.status && { status: q.status }),
      ...(q.response && { response: q.response, status: 'PUBLISHED' }),
      ...(q.parentalForm && { status: 'PUBLISHED', consentFileId: q.parentalForm === 'UPLOADED' ? { not: null } : null }),
      ...(search && {
        OR: [
          { student: { firstName: { contains: search, mode: 'insensitive' } } }, { student: { lastName: { contains: search, mode: 'insensitive' } } },
          { student: { username: { contains: search, mode: 'insensitive' } } }, { referenceNumber: { contains: search, mode: 'insensitive' } },
          { school: { name: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };
  }

  /** The invitations (filters: camp, school, student, status, answer, delivery), with the latest student e-mail's state. */
  async invitations(q: InvitationQuery) {
    const where = this.invitationWhere(q);
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const all = q.delivery ? await this.prisma.campInvitation.findMany({ where, select: { id: true } }) : null;
    let ids: string[] | null = null;
    if (all) {
      const states = await this.studentEmailStates(all.map((r) => r.id));
      ids = all.map((r) => r.id).filter((id) => (states.get(id) ?? 'NONE') === q.delivery);
    }
    const finalWhere: Prisma.CampInvitationWhereInput = ids ? { id: { in: ids } } : where;
    const [total, rows] = await Promise.all([
      this.prisma.campInvitation.count({ where: finalWhere }),
      this.prisma.campInvitation.findMany({
        where: finalWhere, skip: (page - 1) * limit, take: limit,
        include: {
          student: { select: { firstName: true, lastName: true, username: true, gender: true, email: true, gradeLevel: true, division: { select: { name: true } } } },
          school: { select: { id: true, name: true, district: true, code: true } },
          discipline: { select: { name: true } }, camp: { select: { campName: true, arrivalMode: true } },
        },
        orderBy: [{ camp: { createdAt: 'desc' } }, { referenceNumber: 'asc' }, { assignedAt: 'asc' }],
      }),
    ]);
    const states = await this.studentEmailStates(rows.map((r) => r.id));
    return {
      page, limit, total,
      invitations: rows.map((r) => ({
        id: r.id, campId: r.campId, campName: r.camp.campName, status: r.status, referenceNumber: r.referenceNumber,
        studentId: r.studentId, studentName: personName(r.student), username: r.student.username, gender: r.student.gender,
        studentEmail: r.student.email, gradeLevel: r.student.gradeLevel, level: r.student.division?.name ?? null,
        schoolId: r.school?.id ?? null, schoolName: r.school?.name ?? null, schoolCode: r.school?.code ?? null, district: r.school?.district ?? null,
        subject: subjectName(r.discipline.name), stream: r.stream, assignedAt: r.assignedAt, publishedAt: r.publishedAt,
        emailState: states.get(r.id) ?? 'NONE', resendCount: r.resendCount, reminderCount: r.reminderCount, lastReminderAt: r.lastReminderAt,
        response: r.response, respondedAt: r.respondedAt, responseCount: r.responseCount,
        arrivalDate: r.arrivalDate, arrivalTime: r.arrivalTime, arrivalPeriod: r.arrivalPeriod,
        contactPhone: r.contactPhone, guardianName: r.guardianName, guardianPhone: r.guardianPhone, declineReason: r.declineReason, notes: r.notes,
        parentalForm: { uploaded: !!r.consentFileId, uploadedAt: r.consentUploadedAt },
      })),
    };
  }

  /** The state of each invitation's latest student invitation e-mail (NONE: not sent, e.g. no e-mail address). */
  private async studentEmailStates(invitationIds: string[]): Promise<Map<string, string>> {
    if (!invitationIds.length) return new Map();
    const emails = await this.prisma.campEmail.findMany({
      where: { invitationId: { in: invitationIds }, kind: { in: ['STUDENT_INVITATION', 'STUDENT_RESEND'] } },
      select: { invitationId: true, deliveryId: true, createdAt: true }, orderBy: { createdAt: 'asc' },
    });
    const statuses = await this.deliveryStatuses(emails.map((e) => e.deliveryId));
    const out = new Map<string, string>();
    for (const e of emails) out.set(e.invitationId!, statuses.get(e.deliveryId) ?? 'PENDING');
    return out;
  }

  /** The dashboard: totals, per camp, per subject, and the schools with students awaiting confirmation. */
  async dashboard(q: { campId?: string; schoolId?: string }) {
    const where: Prisma.CampInvitationWhereInput = { ...(q.campId && { campId: q.campId }), ...(q.schoolId && { schoolId: q.schoolId }) };
    const [byStatus, byCamp, bySubject] = await Promise.all([
      this.prisma.campInvitation.groupBy({ by: ['status', 'response'], where, _count: { _all: true } }),
      this.prisma.campInvitation.groupBy({ by: ['campId', 'status', 'response'], where, _count: { _all: true } }),
      this.prisma.campInvitation.groupBy({ by: ['disciplineId', 'status', 'response'], where, _count: { _all: true } }),
    ]);
    const sum = <T extends { _count: { _all: number } }>(rows: T[], f: (r: T) => boolean) => rows.filter(f).reduce((s, r) => s + r._count._all, 0);
    const emailWhere: Prisma.CampEmailWhereInput = { kind: { in: ['STUDENT_INVITATION', 'STUDENT_RESEND'] }, ...(q.campId && { campId: q.campId }), ...(q.schoolId && { invitation: { schoolId: q.schoolId } }) };
    const emails = await this.prisma.campEmail.findMany({ where: emailWhere, select: { deliveryId: true } });
    const statuses = await this.deliveryStatuses(emails.map((e) => e.deliveryId));
    const delivery = { sent: 0, pending: 0, failed: 0 };
    for (const s of statuses.values()) { if (s === 'SENT') delivery.sent++; else if (s === 'FAILED') delivery.failed++; else delivery.pending++; }
    const schoolFailures = await this.prisma.campEmail.findMany({ where: { kind: { in: ['SCHOOL_INVITATION', 'SCHOOL_REMINDER'] }, ...(q.campId && { campId: q.campId }), ...(q.schoolId && { schoolId: q.schoolId }) }, select: { deliveryId: true } });
    const schoolStatuses = await this.deliveryStatuses(schoolFailures.map((e) => e.deliveryId));
    const camps = await this.prisma.camp.findMany({ where: { id: { in: [...new Set(byCamp.map((r) => r.campId))] } }, select: { id: true, campName: true, disciplineId: true } });
    const subjects = await this.prisma.discipline.findMany({ where: { id: { in: [...new Set(bySubject.map((r) => r.disciplineId))] } }, select: { id: true, name: true } });
    const breakdown = <T extends { _count: { _all: number }; status: string; response: string }>(rows: T[]) => ({
      selected: sum(rows, () => true), published: sum(rows, (r) => r.status === 'PUBLISHED'),
      confirmed: sum(rows, (r) => r.response === 'ATTENDING'), declined: sum(rows, (r) => r.response === 'DECLINED'),
      awaiting: sum(rows, (r) => r.status === 'PUBLISHED' && r.response === 'PENDING'),
    });
    const pendingSchools = await this.prisma.campInvitation.groupBy({
      by: ['schoolId'], where: { ...where, status: 'PUBLISHED', response: 'PENDING', schoolId: { not: null } }, _count: { _all: true },
      orderBy: { _count: { schoolId: 'desc' } }, take: 50,
    });
    const schoolNames = new Map((await this.prisma.school.findMany({ where: { id: { in: pendingSchools.map((s) => s.schoolId!) } }, select: { id: true, name: true, district: true } })).map((s) => [s.id, s]));
    // Shared with (owner 2026-12-11): the distinct schools, LMS users and addresses notices went to (not withdrawn).
    const noticeRecipients = await this.prisma.campNoticeRecipient.findMany({
      where: { withdrawnAt: null, ...(q.campId && { notice: { camps: { some: { campId: q.campId } } } }) }, select: { kind: true, schoolId: true, userId: true, email: true },
    });
    const distinct = (kind: string, key: (r: (typeof noticeRecipients)[number]) => string | null) =>
      new Set(noticeRecipients.filter((r) => r.kind === kind).map(key).filter(Boolean)).size;
    const shared = { schools: distinct('SCHOOL', (r) => r.schoolId), users: distinct('USER', (r) => r.userId), emails: distinct('EMAIL', (r) => r.email) };
    return {
      shared,
      totals: { ...breakdown(byStatus), assigned: sum(byStatus, (r) => r.status === 'ASSIGNED'), queued: sum(byStatus, (r) => r.status === 'QUEUED'), emails: delivery, schoolEmailFailures: [...schoolStatuses.values()].filter((s) => s === 'FAILED').length },
      byCamp: camps.map((c) => ({ campId: c.id, campName: c.campName, ...breakdown(byCamp.filter((r) => r.campId === c.id)) })),
      bySubject: subjects.map((s) => ({ subject: subjectName(s.name), ...breakdown(bySubject.filter((r) => r.disciplineId === s.id)) })),
      schoolsAwaiting: pendingSchools.map((s) => ({ schoolId: s.schoolId, schoolName: schoolNames.get(s.schoolId!)?.name ?? '', district: schoolNames.get(s.schoolId!)?.district ?? null, awaiting: s._count._all })),
    };
  }

  /** The letter of one invitation: the frozen one once published, else the current draft (with its current details). */
  async letterPdf(id: string) {
    const inv = await this.prisma.campInvitation.findUnique({
      where: { id },
      include: { camp: true, discipline: { select: { name: true } }, school: { select: { name: true, district: true } }, student: { select: { firstName: true, lastName: true } } },
    });
    if (!inv) throw new NotFoundException('Invitation not found.');
    const frozen = inv.values as unknown as FrozenLetter | null;
    const f = inv.status === 'PUBLISHED' && frozen
      ? frozen
      : await this.letters.build({ camp: inv.camp, subjectName: subjectName(inv.discipline.name), student: inv.student, school: inv.school, reference: inv.referenceNumber ?? 'ROF/CAMP/(assigned when sent)', invitationId: inv.id });
    return { pdf: await this.letters.pdf(f.letter, f.subject), fileName: `${(inv.referenceNumber ?? `camp-letter-${personName(inv.student)}`).replace(/[^\w.-]+/g, '-')}.pdf` };
  }

  /** The communication history of an invitation (or a camp): every e-mail, its recipient kind and delivery. */
  async emails(q: { campId?: string; invitationId?: string }) {
    if (!q.campId && !q.invitationId) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_QUERY', 'Choose a camp or an invitation.');
    const rows = await this.prisma.campEmail.findMany({
      where: { ...(q.campId && campEmailOfCamp(q.campId)), ...(q.invitationId && { invitationId: q.invitationId }) },
      orderBy: { createdAt: 'desc' }, take: 500,
    });
    const deliveries = await this.prisma.emailDelivery.findMany({ where: { id: { in: rows.map((r) => r.deliveryId) } }, select: { id: true, status: true, attempts: true, errorMessage: true, attemptedAt: true } });
    const byId = new Map(deliveries.map((d) => [d.id, d]));
    const schools = new Map((await this.prisma.school.findMany({ where: { id: { in: rows.map((r) => r.schoolId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return rows.map((r) => ({
      id: r.id, kind: r.kind, recipient: r.recipient, invitationId: r.invitationId, schoolId: r.schoolId, schoolName: r.schoolId ? schools.get(r.schoolId) ?? null : null,
      studentCount: r.studentCount, createdAt: r.createdAt, status: byId.get(r.deliveryId)?.status ?? 'PENDING', attempts: byId.get(r.deliveryId)?.attempts ?? 0,
      error: byId.get(r.deliveryId)?.errorMessage ?? null, lastAttemptAt: byId.get(r.deliveryId)?.attemptedAt ?? null,
    }));
  }

  /** Re-queue the FAILED camp e-mails of a camp, a school or an invitation (a sent one is never sent again). */
  async retry(q: { campId?: string; schoolId?: string; invitationId?: string }, caller: CallerCtx) {
    if (!q.campId && !q.invitationId) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_QUERY', 'Choose a camp or an invitation.');
    const rows = await this.prisma.campEmail.findMany({
      where: { AND: [
        ...(q.campId ? [campEmailOfCamp(q.campId)] : []), ...(q.invitationId ? [{ invitationId: q.invitationId }] : []),
        ...(q.schoolId ? [{ OR: [{ schoolId: q.schoolId }, { invitation: { schoolId: q.schoolId } }] }] : []),
      ] },
      select: { deliveryId: true },
    });
    const { count } = await this.prisma.emailDelivery.updateMany({
      where: { id: { in: rows.map((r) => r.deliveryId) }, status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), errorMessage: null, lockedAt: null },
    });
    if (count === 0) throw new AppError(HttpStatus.CONFLICT, 'NOTHING_TO_RETRY', 'No failed e-mail to send again.');
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_RETRIED', entity: q.invitationId ? 'CampInvitation' : 'Camp', entityId: q.invitationId ?? q.campId!, metadata: { retried: count, schoolId: q.schoolId ?? null } });
    return { retried: count };
  }

  /** Send the student's invitation e-mail again (a reason is required). The letter, reference and answer are unchanged. */
  async resend(id: string, reason: string, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, include: { camp: true, discipline: { select: { name: true } }, student: { select: { id: true, firstName: true, email: true, isActive: true } } } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    if (inv.status !== 'PUBLISHED') throw new AppError(HttpStatus.CONFLICT, 'NOT_PUBLISHED', 'This invitation has not been sent yet: publish it.');
    if (!isUsableEmail(inv.student.email) || !inv.student.isActive) throw new AppError(HttpStatus.CONFLICT, 'NO_EMAIL', 'This student has no usable e-mail address.');
    const frozen = inv.values as unknown as FrozenLetter;
    const brand = await this.mailer.brand();
    await this.prisma.$transaction(async (tx) => {
      const m = this.mailer.studentInvitation({
        firstName: inv.student.firstName, subject: frozen.subject, campName: inv.camp.campName, campSubject: subjectName(inv.discipline.name),
        dates: inv.camp.campDates, venue: inv.camp.venue, deadline: formatLetterDate(inv.camp.confirmationDeadline), link: this.letters.studentLink(inv.id), resend: true,
      });
      await this.mailer.queue(tx, brand, { campId: inv.campId, kind: 'STUDENT_RESEND', recipient: inv.student.email!, recipientId: inv.student.id, invitationId: inv.id, createdById: caller.id, subject: m.subject, content: m.content });
      await tx.campInvitation.update({ where: { id }, data: { resendCount: { increment: 1 }, studentEmail: inv.student.email } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATION_RESENT', entity: 'CampInvitation', entityId: id, metadata: { reason: reason.slice(0, 500), referenceNumber: inv.referenceNumber } }, tx);
    });
    return { resent: true };
  }

  /**
   * Remind the students who have not answered (of a camp, optionally of one school or chosen invitations), each at most
   * once in 20 hours. Returns how many were reminded and skipped.
   */
  /**
   * Remind students by e-mail (each at most once in 20 hours): those who have not answered, or (missingForm, owner
   * 2026-12-12) those who will attend but have not uploaded their signed parental release form.
   */
  async remindStudents(q: { campId: string; schoolId?: string; invitationIds?: string[]; missingForm?: boolean }, caller: CallerCtx | null, viaSchool = false) {
    const camp = await this.requireCamp(q.campId);
    if (camp.confirmationDeadline.getTime() <= Date.now()) throw new AppError(HttpStatus.CONFLICT, 'RESPONSES_CLOSED', 'The confirmation deadline has passed.');
    const rows = await this.prisma.campInvitation.findMany({
      where: { campId: q.campId, status: 'PUBLISHED', ...(q.missingForm ? { response: 'ATTENDING', consentFileId: null } : { response: 'PENDING' }), ...(q.schoolId && { schoolId: q.schoolId }), ...(q.invitationIds?.length && { id: { in: q.invitationIds } }) },
      include: { student: { select: { id: true, firstName: true, email: true, isActive: true } } },
    });
    const since = new Date(Date.now() - REMIND_GAP_MS);
    const brand = await this.mailer.brand();
    let reminded = 0;
    let skipped = 0;
    for (const r of rows) {
      if ((r.lastReminderAt && r.lastReminderAt > since) || !isUsableEmail(r.student.email) || !r.student.isActive) { skipped++; continue; }
      await this.prisma.$transaction(async (tx) => {
        // Claim the reminder (a concurrent run skips it), then queue it.
        const { count } = await tx.campInvitation.updateMany({ where: { id: r.id, OR: [{ lastReminderAt: null }, { lastReminderAt: { lte: since } }] }, data: { lastReminderAt: new Date(), reminderCount: { increment: 1 } } });
        if (!count) { skipped++; return; }
        const v = { firstName: r.student.firstName, campName: camp.campName, deadline: formatLetterDate(camp.confirmationDeadline), link: this.letters.studentLink(r.id) };
        const m = q.missingForm ? this.mailer.studentFormReminder(v) : this.mailer.studentReminder(v);
        await this.mailer.queue(tx, brand, { campId: camp.id, kind: 'STUDENT_REMINDER', recipient: r.student.email!, recipientId: r.student.id, invitationId: r.id, createdById: caller?.id ?? null, subject: m.subject, content: m.content });
        reminded++;
      });
    }
    await this.audit.log({ actorId: caller?.id ?? null, actorRole: caller?.role, action: 'CAMP_REMINDERS_SENT', entity: 'Camp', entityId: camp.id, metadata: { students: reminded, skipped, schoolId: q.schoolId ?? null, viaSchool, ...(q.missingForm && { missingForm: true }) } });
    return { reminded, skipped };
  }

  /** One consolidated reminder per school with students who have not answered (each school at most once in 20 hours). */
  /**
   * Remind schools of their students who have not answered (owner 2026-12-11; review fix 2026-12-11). Each school is
   * reminded at most once per REMIND_GAP_MS for a camp, whoever asks and on whichever backend instance: the reminder
   * is CLAIMED atomically on its (camp, school) row — a conditional upsert that only succeeds when the last reminder is
   * older than the interval — in the same transaction that queues the e-mails to all of the school's addresses. Two
   * simultaneous requests: the second waits on the row lock, then finds the claim taken and queues nothing. A school
   * with several addresses is one reminder event (one claim, one e-mail per address).
   */
  async remindSchools(q: { campId: string; schoolIds?: string[] }, caller: CallerCtx) {
    const camp = await this.requireCamp(q.campId);
    if (camp.confirmationDeadline.getTime() <= Date.now()) throw new AppError(HttpStatus.CONFLICT, 'RESPONSES_CLOSED', 'The confirmation deadline has passed.');
    const rows = await this.prisma.campInvitation.findMany({
      where: { campId: q.campId, status: 'PUBLISHED', response: 'PENDING', schoolId: q.schoolIds?.length ? { in: q.schoolIds } : { not: null } },
      select: { schoolId: true, school: { select: { name: true } }, student: { select: { firstName: true, lastName: true } }, discipline: { select: { name: true } } },
      orderBy: [{ student: { lastName: 'asc' } }],
    });
    const bySchool = new Map<string, { name: string; students: SchoolStudentLine[] }>();
    for (const r of rows) {
      const s = bySchool.get(r.schoolId!) ?? { name: r.school!.name, students: [] };
      s.students.push({ name: personName(r.student), camp: camp.campName, subject: subjectName(r.discipline.name) });
      bySchool.set(r.schoolId!, s);
    }
    const recipients = await this.lastSchoolRecipients(camp.id, [...bySchool.keys()]);
    const brand = await this.mailer.brand();
    const gapSeconds = Math.round(REMIND_GAP_MS / 1000);
    let schools = 0;
    const skipped: { schoolId: string; reason: 'RECENTLY_REMINDED' | 'NO_RECIPIENT' }[] = [];
    for (const [schoolId, school] of bySchool) {
      const to = recipients.get(schoolId) ?? [];
      if (!to.length) { skipped.push({ schoolId, reason: 'NO_RECIPIENT' }); continue; }
      const queued = await this.prisma.$transaction(async (tx) => {
        // The claim: inserted the first time; afterwards updated only when the last reminder is older than the interval.
        const claimed = await tx.$queryRaw<{ campId: string }[]>`
          INSERT INTO "CampSchoolReminder" ("campId", "schoolId", "lastRemindedAt", "reminderCount")
          VALUES (${camp.id}, ${schoolId}, (NOW() AT TIME ZONE 'UTC'), 1)
          ON CONFLICT ("campId", "schoolId") DO UPDATE
            SET "lastRemindedAt" = EXCLUDED."lastRemindedAt", "reminderCount" = "CampSchoolReminder"."reminderCount" + 1
            WHERE "CampSchoolReminder"."lastRemindedAt" <= (NOW() AT TIME ZONE 'UTC') - make_interval(secs => ${gapSeconds})
          RETURNING "campId"`;
        if (!claimed.length) return false;
        const m = this.mailer.schoolReminder({ schoolName: school.name, students: school.students });
        for (const recipient of to) {
          await this.mailer.queue(tx, brand, { campId: camp.id, kind: 'SCHOOL_REMINDER', recipient, schoolId, studentCount: school.students.length, createdById: caller.id, subject: m.subject, content: m.content });
        }
        return true;
      });
      if (queued) schools++;
      else skipped.push({ schoolId, reason: 'RECENTLY_REMINDED' });
    }
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_REMINDERS_SENT', entity: 'Camp', entityId: camp.id, metadata: { schools, skipped: skipped.length } });
    return { schools, skipped };
  }

  /** The school recipients used for this camp before (the publication's), else the school's defaults. */
  private async lastSchoolRecipients(campId: string, schoolIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const sent = await this.prisma.campEmail.findMany({ where: { campId, kind: 'SCHOOL_INVITATION', schoolId: { in: schoolIds } }, select: { schoolId: true, recipient: true } });
    for (const e of sent) out.set(e.schoolId!, [...new Set([...(out.get(e.schoolId!) ?? []), e.recipient])]);
    const missing = schoolIds.filter((id) => !out.has(id));
    const defaults = await this.defaultRecipients(missing);
    for (const id of missing) out.set(id, (defaults.get(id) ?? []).map((r) => r.email));
    return out;
  }

  /**
   * Correct an answer (campInvitations.manage), any time: audited with the original and the new values, who and when.
   * The same validation as the student's own answer, without the deadline.
   */
  async correctResponse(id: string, input: ResponseInput & { reason: string }, caller: CallerCtx) {
    const inv = await this.prisma.campInvitation.findUnique({ where: { id }, include: { camp: { select: { arrivalMode: true, arrivalPeriods: true } } } });
    if (!inv) throw new NotFoundException('Invitation not found.');
    if (inv.status !== 'PUBLISHED') throw new AppError(HttpStatus.CONFLICT, 'NOT_PUBLISHED', 'This invitation has not been sent yet.');
    const problems = responseProblems(input, inv.camp);
    if (problems.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_RESPONSE', 'Some answers are missing or not valid.', { problems });
    const next = answerData(input, inv.camp.arrivalMode);
    const fields = ['response', 'arrivalDate', 'arrivalTime', 'arrivalPeriod', 'contactPhone', 'guardianName', 'guardianPhone', 'declineReason', 'notes'] as const;
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of fields) if ((inv[k] ?? null) !== (next[k] ?? null)) changes[k] = { from: inv[k] ?? null, to: next[k] ?? null };
    await this.prisma.$transaction(async (tx) => {
      await tx.campInvitation.update({ where: { id }, data: { ...next, respondedAt: inv.respondedAt ?? new Date() } });
      // Phone numbers stay out of the audit log: their change is recorded, not their value.
      const safe = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, /phone/i.test(k) ? { from: v.from ? '(set)' : null, to: v.to ? '(set)' : null } : v]));
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_RESPONSE_CORRECTED', entity: 'CampInvitation', entityId: id, metadata: { reason: input.reason.slice(0, 500), changes: safe } }, tx);
    });
    return { corrected: true, changed: Object.keys(changes) };
  }

  /** The history of an invitation's answer corrections (who, when, what, why). */
  async corrections(id: string) {
    const rows = await this.prisma.auditLog.findMany({ where: { entity: 'CampInvitation', entityId: id, action: 'CAMP_RESPONSE_CORRECTED' }, orderBy: { createdAt: 'desc' }, select: { id: true, actorId: true, createdAt: true, metadata: true } });
    const people = new Map((await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId).filter((x): x is string => !!x) } }, select: { id: true, firstName: true, lastName: true } })).map((u) => [u.id, personName(u)]));
    return rows.map((r) => ({ id: r.id, by: r.actorId ? people.get(r.actorId) ?? null : null, at: r.createdAt, ...(r.metadata as object) }));
  }

  /** The invitations as CSV (the same filters as the list; no spreadsheet formula). */
  async invitationsCsv(q: InvitationQuery, caller: CallerCtx): Promise<string> {
    const { invitations } = await this.invitations({ ...q, page: 1, limit: 200 });
    let all = invitations;
    const total = (await this.invitations({ ...q, page: 1, limit: 1 })).total;
    for (let page = 2; all.length < total; page++) all = all.concat((await this.invitations({ ...q, page, limit: 200 })).invitations);
    const head = ['Camp', 'Reference', 'Student', 'Username', 'Gender', 'School', 'District', 'Subject', 'Stream', 'Status', 'E-mail', 'Answer', 'Answered', 'Arrival date', 'Arrival time', 'Arrival period', 'Student phone', 'Parent or guardian', 'Parent or guardian phone', 'Reason for not attending', 'Notes', 'Parental form'];
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = all.map((i) => [
      i.campName, i.referenceNumber, i.studentName, i.username, i.gender, i.schoolName, i.district, i.subject, i.stream, i.status, i.emailState, i.response,
      i.respondedAt, i.arrivalDate, i.arrivalTime, i.arrivalPeriod, i.contactPhone, i.guardianName, i.guardianPhone, i.declineReason, i.notes,
      i.status !== 'PUBLISHED' ? '' : i.parentalForm.uploaded ? `Uploaded ${i.parentalForm.uploadedAt?.toISOString().slice(0, 10) ?? ''}`.trim() : 'Missing',
    ].map(cell).join(','));
    await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'CAMP_INVITATIONS_EXPORTED', entity: 'Camp', entityId: q.campId ?? 'all', metadata: { rows: all.length, schoolId: q.schoolId ?? null } });
    return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`;
  }

  // ── Schools ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Every active e-mail address of each school (the primary ones first; read through the school; never a phone). */
  private async schoolEmailsBySchool(schoolIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!schoolIds.length) return out;
    const schools = await this.prisma.school.findMany({
      where: { id: { in: [...new Set(schoolIds)] } },
      select: { id: true, contacts: { where: { type: 'EMAIL', removedAt: null }, select: { value: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] } },
    });
    for (const s of schools) {
      const usable = s.contacts.filter((c) => isUsableEmail(c.value));
      if (usable.length) out.set(s.id, [...new Set(usable.map((c) => c.value))]);
    }
    return out;
  }

  /**
   * The head teacher, the contact person and the Olympiad coordinator of each school's latest competition registration
   * (not rejected or withdrawn), as the school gave them (owner 2026-12-12).
   */
  private async registrationContactsBySchool(schoolIds: string[]): Promise<Map<string, { email: string; label: string }[]>> {
    const out = new Map<string, { email: string; label: string }[]>();
    if (!schoolIds.length) return out;
    const rows = await this.prisma.competitionRegistration.findMany({
      where: { schoolId: { in: [...new Set(schoolIds)] }, status: { notIn: ['REJECTED', 'WITHDRAWN'] } },
      select: {
        schoolId: true, headTeacherFirstName: true, headTeacherLastName: true, headTeacherEmail: true,
        contactFirstName: true, contactLastName: true, contactEmail: true,
        coordinatorFirstName: true, coordinatorLastName: true, coordinatorEmail: true,
      },
      orderBy: { submittedAt: 'desc' },
    });
    for (const r of rows) {
      if (!r.schoolId || out.has(r.schoolId)) continue;   // the latest registration only
      const name = (first: string, last: string) => `${first} ${last}`.replace(/\s+/g, ' ').trim();
      out.set(r.schoolId, [
        { email: r.headTeacherEmail, label: `${name(r.headTeacherFirstName, r.headTeacherLastName)} (Head teacher)` },
        { email: r.contactEmail, label: `${name(r.contactFirstName, r.contactLastName)} (Contact person)` },
        { email: r.coordinatorEmail, label: `${name(r.coordinatorFirstName, r.coordinatorLastName)} (Olympiad coordinator)` },
      ]);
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

  arrivalText = arrivalText;
}

/** The database fields of an answer (shared with the student's own answer). */
export function answerData(input: ResponseInput, mode: 'EXACT_TIME' | 'PERIODS') {
  const attending = input.attending;
  return {
    response: attending ? ('ATTENDING' as const) : ('DECLINED' as const),
    arrivalDate: attending ? input.arrivalDate! : null,
    arrivalTime: attending && mode === 'EXACT_TIME' ? input.arrivalTime! : null,
    arrivalPeriod: attending && mode === 'PERIODS' ? input.arrivalPeriod! : null,
    contactPhone: clean(input.contactPhone, 30),
    guardianName: attending ? clean(input.guardianName, 120) : clean(input.guardianName, 120),
    guardianPhone: clean(input.guardianPhone, 30),
    declineReason: attending ? null : clean(input.declineReason, 1000),
    notes: clean(input.notes, 1000),
  };
}
