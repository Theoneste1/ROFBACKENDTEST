/**
 * Competitions (owner 2026-12-08): schools register for a competition edition through a public form (no account), and
 * ROF reviews the registrations in the LMS.
 *
 *  - One registration per school per edition, enforced by the database: UNIQUE (editionId, schoolKey), schoolKey
 *    "id:<schoolId>" (directory school) or "code:<code>" (not listed). Inserted in a transaction; a duplicate (P2002)
 *    is 409 ALREADY_REGISTERED and an existing registration is never overwritten.
 *  - Idempotent: the Idempotency-Key (UUID v4) and the SHA-256 of the body are stored with the response; the same key and
 *    body replay it (200, replayed: true); the same key with another body is 409 IDEMPOTENCY_KEY_REUSED.
 *  - The public check answers only whether a school is registered, with the status and date — never a reference, a
 *    name, an e-mail, a phone, a count or a bank detail.
 *  - Holders of competitions.registrations.view see contacts' e-mails and phones and bank accounts masked; full values,
 *    status changes, corrections, linking, export and editions need competitions.registrations.manage.
 *  - Audit metadata never contains personal data (reference, ids, field NAMES, filters, counts).
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'crypto';

import { AuditService } from '../audit/audit.service.js';
import { maskAccountNumber, numberInstruction } from '../banking/banking-rules.js';
import { BankingService } from '../banking/banking.service.js';
import { maskEmail } from '../auth/activation.service.js';
import { PermissionService } from '../auth/permission.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { pageArgs, paginated } from '../common/pagination.js';
import { renderXlsx } from '../custom-reports/report-documents.js';
import { emailSiteUrl } from '../email/email-brand.js';
import { Prisma, type CompetitionRegistration } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toCsv } from '../reports/csv.js';
import { PUBLIC_SCHOOL_WHERE, publicDirectoryHasPlace } from '../schools/school-directory.js';
import { maskPhone } from '../users/contact-masking.js';
import {
  canonicalJson, confirmationEmail, COUNT_LEVELS, RESOURCES_LINK, editionMessage, MESSAGES, readCorrection, readRegistration, REGISTRATION_STATUSES,
  registrationFlags, registrationReference, registrationState, SCHOOL_TYPES, schoolKeyOf, statusChangeProblem,
  type Coordinator, type Counts, type FieldErrors, type PublicRegistrationInput, type RegistrationInput, type RegistrationStatus,
} from './registration.rules.js';
import { CompetitionCoordinatorAccountsService } from './coordinator-accounts.service.js';
import { normalisePhone } from '../schools/directory/school-contacts.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RegistrationFilters {
  editionId?: string; q?: string; status?: RegistrationStatus; province?: string; district?: string;
  schoolType?: string; flag?: 'SCHOOL_NOT_LISTED' | 'LEVEL_MISMATCH';
}
export interface ListQuery extends RegistrationFilters {
  page?: number; limit?: number; sort?: 'submittedAt' | 'schoolName' | 'reference' | 'total'; order?: 'asc' | 'desc';
}
export interface EditionInput {
  year?: number; name?: string; status?: 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
  registrationOpensAt?: string; registrationClosesAt?: string; closedMessage?: string | null;
  /** Owner 2026-12-08: the competition day and the information for registered schools (both optional; null clears). */
  competitionDate?: string | null; schoolInformation?: string | null;
}

/** 422 with the problems keyed by field path (the `errors` of the error response). */
export function fieldErrors(errors: FieldErrors, code = 'VALIDATION_FAILED', message?: string): AppError {
  const first = Object.values(errors)[0];
  const err = new AppError(HttpStatus.UNPROCESSABLE_ENTITY, code, message ?? `Please check the form: ${first ?? 'some answers are not valid.'}`);
  (err.getResponse() as Record<string, unknown>).errors = errors;
  return err;
}

const isP2002 = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const REG_INCLUDE = {
  edition: { select: { id: true, year: true, name: true } },
  school: { select: { levels: { select: { levelCode: true } } } },
} as const;
type RegRow = CompetitionRegistration & { edition: { id: string; year: number; name: string }; school: { levels: { levelCode: string }[] } | null };

@Injectable()
export class CompetitionRegistrationsService {
  private readonly logger = new Logger(CompetitionRegistrationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly banking: BankingService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly permissions: PermissionService,
    private readonly config: ConfigService,
    private readonly coordinators: CompetitionCoordinatorAccountsService,
  ) {}

  // ═══════════════════════════════════════════════════════════════════════════
  // Public
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * The edition shown to the public (drafts and archives never): an OPEN edition accepting registrations now (the latest
   * year), else the OPEN edition opening soonest, else the latest OPEN or CLOSED one.
   */
  private async current() {
    const open = await this.prisma.competitionEdition.findMany({ where: { status: 'OPEN' }, orderBy: { year: 'desc' } });
    const now = new Date();
    return open.find((e) => registrationState(e, now) === 'OPEN')
      ?? open.filter((e) => registrationState(e, now) === 'NOT_YET_OPEN').sort((a, b) => +a.registrationOpensAt - +b.registrationOpensAt)[0]
      ?? this.prisma.competitionEdition.findFirst({ where: { status: { in: ['OPEN', 'CLOSED'] } }, orderBy: { year: 'desc' } });
  }

  async currentEdition() {
    const e = await this.current();
    if (!e) return { edition: null };
    return {
      edition: {
        id: e.id, year: e.year, name: e.name, status: e.status,
        registrationOpensAt: e.registrationOpensAt, registrationClosesAt: e.registrationClosesAt,
        registrationState: registrationState(e), message: editionMessage(e),
      },
    };
  }

  /** The managed bank list (active banks only) with each bank's account-number rule. */
  async banks() {
    const banks = (await this.banking.banks()).filter((b) => b.active);
    return { banks: banks.map((b) => ({ name: b.name, minDigits: b.minDigits, maxDigits: b.maxDigits, instruction: numberInstruction(b) })) };
  }

  /** Public directory facts of one school (the form prefills the school type and warns about levels). */
  async schoolFacts(id: string) {
    const s = await this.prisma.school.findFirst({
      where: { id, ...PUBLIC_SCHOOL_WHERE },
      select: { id: true, name: true, code: true, province: true, district: true, sector: true, ownership: true, levels: { select: { levelCode: true } } },
    });
    if (!s) throw new AppError(HttpStatus.NOT_FOUND, 'SCHOOL_NOT_FOUND', 'This school is not in the directory. Choose it again from the list.');
    // "Use our records" (owner 2026-12-08): a MASKED summary of the school's primary teacher only — the form offers
    // to use them; the full name, e-mail and phone never leave the server (filled in on submission).
    const t = await this.primaryTeacher(s.id);
    const tPhone = t?.phone ? normalisePhone(t.phone) : null;
    const primaryTeacher = t
      ? { name: `${t.firstName.trim().charAt(0).toUpperCase()}. ${t.lastName.trim()}`, email: maskEmail(t.email), phone: maskPhone(tPhone), hasPhone: !!tPhone }
      : null;
    return { ...s, levels: s.levels.map((l) => l.levelCode).sort(), primaryTeacher };
  }

  /**
   * Is this school registered for the edition? Status and date only (no reference, no personal data). The same shape
   * whether or not the school exists; an unknown code is simply not registered.
   */
  async check(q: { schoolId?: string; schoolCode?: string; editionId?: string }) {
    const edition = q.editionId
      ? await this.prisma.competitionEdition.findFirst({ where: { id: q.editionId, status: { not: 'DRAFT' } } })
      : await this.current();
    const directory = await this.prisma.school.findFirst({
      where: q.schoolId ? { id: q.schoolId, ...PUBLIC_SCHOOL_WHERE } : { code: q.schoolCode, ...PUBLIC_SCHOOL_WHERE },
      select: { id: true, name: true, code: true, district: true },
    });
    const code = directory?.code ?? (q.schoolId ? null : q.schoolCode ?? null);
    const keys = [...(directory ? [`id:${directory.id}`] : []), ...(code ? [`code:${code}`] : [])];
    const reg = edition && keys.length
      ? await this.prisma.competitionRegistration.findFirst({
        where: { editionId: edition.id, OR: [{ schoolKey: { in: keys } }, ...(code ? [{ proposedSchoolCode: code }, { schoolCode: code }] : [])] },
        select: { status: true, submittedAt: true, schoolName: true, schoolCode: true, schoolDistrict: true },
        orderBy: { submittedAt: 'asc' },
      })
      : null;
    const school = directory
      ? { id: directory.id, name: directory.name, code: directory.code, district: directory.district }
      : reg ? { id: null, name: reg.schoolName, code: reg.schoolCode, district: reg.schoolDistrict } : null;
    return {
      edition: edition ? { id: edition.id, year: edition.year, name: edition.name } : null,
      school,
      registered: !!reg,
      registration: reg ? { status: reg.status, submittedAt: reg.submittedAt } : null,
    };
  }

  /**
   * The public list of registered schools for an edition (owner 2026-12-08: a school finds itself on the list after
   * registering). School facts only: name, code, province, district, sector, status and date.
   */
  async registeredSchools(q: { q?: string; district?: string; editionId?: string; page?: number; limit?: number }) {
    const edition = q.editionId
      ? await this.prisma.competitionEdition.findFirst({ where: { id: q.editionId, status: { not: 'DRAFT' } } })
      : await this.current();
    const { page, limit, skip, take } = pageArgs({ page: q.page, limit: Math.min(q.limit ?? 20, 50) });
    const editionOut = edition ? { id: edition.id, year: edition.year, name: edition.name } : null;
    if (!edition) return { edition: null, ...paginated([], 0, page, limit) };
    const text = q.q?.trim();
    const where: Prisma.CompetitionRegistrationWhereInput = {
      editionId: edition.id,
      ...(q.district && { schoolDistrict: q.district }),
      ...(text && { OR: [{ schoolName: { contains: text, mode: 'insensitive' } }, { schoolCode: { startsWith: text } }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.competitionRegistration.findMany({
        where, orderBy: [{ schoolName: 'asc' }, { submittedAt: 'asc' }], skip, take,
        select: { schoolName: true, schoolCode: true, schoolProvince: true, schoolDistrict: true, schoolSector: true, status: true, submittedAt: true },
      }),
      this.prisma.competitionRegistration.count({ where }),
    ]);
    const data = rows.map((r) => ({
      schoolName: r.schoolName, schoolCode: r.schoolCode, province: r.schoolProvince, district: r.schoolDistrict, sector: r.schoolSector,
      status: r.status, submittedAt: r.submittedAt,
    }));
    return { edition: editionOut, ...paginated(data, total, page, limit) };
  }

  /** POST /competitions/registrations. Returns the HTTP status (201, or 200 for a replay) and the body. */
  async register(idempotencyKey: string | undefined, body: unknown): Promise<{ status: 200 | 201; body: Record<string, unknown> }> {
    const key = (idempotencyKey ?? '').trim();
    if (!UUID_V4.test(key)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (a UUID v4), the same for every retry of this form.');
    }
    const requestHash = sha256(canonicalJson(body ?? null));
    const replay = await this.replay(key, requestHash);
    if (replay) return replay;

    const { value: input, errors } = readRegistration(body, await this.banking.banks());
    if (!input) throw fieldErrors(errors);

    const edition = await this.prisma.competitionEdition.findUnique({ where: { id: input.editionId } });
    if (!edition || edition.status === 'DRAFT') throw new AppError(HttpStatus.NOT_FOUND, 'EDITION_NOT_FOUND', 'This competition edition does not exist. Refresh the page and try again.');
    const state = registrationState(edition);
    if (state !== 'OPEN') {
      throw new AppError(HttpStatus.CONFLICT, 'REGISTRATION_CLOSED', editionMessage(edition) ?? 'Registration is closed.', { registrationState: state });
    }

    const school = await this.resolveSchool(input, edition);
    // "Use our records": the chosen school's PRIMARY teacher, read here (never from the browser).
    const value: RegistrationInput = { ...input, coordinator: await this.resolveCoordinator(input.coordinator, school.schoolId) };
    const counts = value.studentCounts;
    const submittedAt = new Date();

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        // The edition's row lock gives each registration the next sequence number (concurrent submissions wait here).
        const { lastSequence } = await tx.competitionEdition.update({ where: { id: edition.id }, data: { lastSequence: { increment: 1 } }, select: { lastSequence: true } });
        const reference = registrationReference(edition.year, lastSequence);
        const id = randomUUID();
        const response = {
          registration: { id, reference, status: 'SUBMITTED', schoolName: school.name, editionName: edition.name, submittedAt: submittedAt.toISOString() },
          replayed: false,
        };
        const reg = await tx.competitionRegistration.create({
          data: {
            id, editionId: edition.id, reference, sequence: lastSequence,
            schoolId: school.schoolId, schoolKey: school.key, schoolName: school.name, schoolCode: school.code,
            schoolProvince: school.province, schoolDistrict: school.district, schoolSector: school.sector, schoolCell: school.cell,
            ...(school.proposed && {
              proposedSchoolName: school.proposed.name, proposedSchoolCode: school.proposed.code, proposedProvince: school.proposed.province,
              proposedDistrict: school.proposed.district, proposedSector: school.proposed.sector, proposedCell: school.proposed.cell,
            }),
            schoolType: value.schoolType,
            ...this.peopleData(value),
            ...bankData(value),
            ...counts, totalStudents: total(counts),
            comments: value.comments, additionalInfo: value.additionalInfo,
            submittedAt, idempotencyKey: key, requestHash, response,
          },
          select: { id: true, reference: true },
        });
        await tx.competitionRegistrationStatusChange.create({ data: { registrationId: reg.id, fromStatus: null, toStatus: 'SUBMITTED' } });
        await this.audit.log({
          actorId: null, action: 'COMPETITION_REGISTRATION_SUBMITTED', entity: 'CompetitionRegistration', entityId: reg.id,
          metadata: { reference, editionId: edition.id, schoolId: school.schoolId, notListed: !school.schoolId },
        }, tx);
        return { reference, response };
      });
      // Owner 2026-12-08: a coordinator with no LMS account becomes a Teacher of the school at once (invitation e-mail).
      const accountCreated = await this.coordinators.createForRegistration(created.response.registration.id);
      await this.confirmationEmails(value, created.reference, school.name, edition, accountCreated).catch((e) => this.logger.error(`confirmation e-mail not queued: ${(e as Error).message}`));
      return { status: 201, body: created.response };
    } catch (e) {
      if (!isP2002(e)) throw e;
      // The same key sent twice at once: the first one won; answer as its replay (or a key reuse).
      const again = await this.replay(key, requestHash);
      if (again) return again;
      const existing = await this.prisma.competitionRegistration.findUnique({
        where: { editionId_schoolKey: { editionId: edition.id, schoolKey: school.key } }, select: { submittedAt: true },
      });
      if (existing) throw alreadyRegistered(edition.name, existing.submittedAt);
      throw e;
    }
  }

  private async replay(key: string, requestHash: string): Promise<{ status: 200; body: Record<string, unknown> } | null> {
    const prior = await this.prisma.competitionRegistration.findUnique({ where: { idempotencyKey: key }, select: { requestHash: true, response: true } });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) {
      throw new AppError(HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different registration. Start a new form.');
    }
    return { status: 200, body: { ...(prior.response as Record<string, unknown>), replayed: true } };
  }

  /** A directory school's active PRIMARY teacher (an active Teacher account), the earliest if the data has several. */
  private primaryTeacher(schoolId: string) {
    return this.prisma.teacherSchoolAssignment.findFirst({
      where: { schoolId, role: 'PRIMARY', isActive: true, teacher: { role: 'TEACHER', accountStatus: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
      select: { teacher: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } } },
    }).then((a) => a?.teacher ?? null);
  }

  /** Typed details stay as they are; "Use our records" becomes the primary teacher's details (with the account's id). */
  private async resolveCoordinator(c: PublicRegistrationInput['coordinator'], schoolId: string | null): Promise<Coordinator> {
    if (!('fromRecord' in c)) return { ...c, userId: null };
    if (!schoolId) throw fieldErrors({ 'coordinator.useSchoolRecord': MESSAGES.recordListed });
    const t = await this.primaryTeacher(schoolId);
    if (!t) throw fieldErrors({ 'coordinator.useSchoolRecord': MESSAGES.useRecord });
    const phone = c.phone ?? (t.phone ? normalisePhone(t.phone) : null);
    if (!phone) throw fieldErrors({ 'coordinator.phone': MESSAGES.recordPhone });
    const email = t.email.trim().toLowerCase();
    return { firstName: t.firstName.trim(), lastName: t.lastName.trim(), email, phone, testDeliveryEmail: c.testDeliveryEmail ?? email, userId: t.id };
  }

  /** The school as registered: a directory school's own values (never the client's), or the proposed school. */
  private async resolveSchool(value: Pick<RegistrationInput, 'school'>, edition: { id: string; name: string }) {
    if ('schoolId' in value.school) {
      const s = await this.prisma.school.findFirst({
        where: { id: value.school.schoolId, ...PUBLIC_SCHOOL_WHERE },
        select: { id: true, name: true, code: true, province: true, district: true, sector: true, cell: true },
      });
      if (!s) throw fieldErrors({ 'school.schoolId': 'This school is not in the directory. Choose it again from the list.' });
      // A school registered earlier as "not listed" with the same code is the same school.
      if (s.code) {
        const earlier = await this.prisma.competitionRegistration.findFirst({
          where: { editionId: edition.id, OR: [{ schoolKey: `code:${s.code}` }, { proposedSchoolCode: s.code }] }, select: { submittedAt: true },
        });
        if (earlier) throw alreadyRegistered(edition.name, earlier.submittedAt);
      }
      return {
        schoolId: s.id, key: schoolKeyOf({ schoolId: s.id }), name: s.name, code: s.code,
        province: s.province ?? '', district: s.district ?? '', sector: s.sector ?? '', cell: s.cell, proposed: null,
      };
    }
    const n = value.school.notListed;
    const listed = await this.prisma.school.findUnique({ where: { code: n.code }, select: { name: true, district: true } });
    if (listed) {
      const message = `This code belongs to ${listed.name}${listed.district ? ` in ${listed.district}` : ''}. Choose it from the list instead.`;
      throw fieldErrors({ 'school.notListed.code': message }, 'SCHOOL_IN_DIRECTORY', message);
    }
    if (!(await publicDirectoryHasPlace(this.prisma, { province: n.province, district: n.district, sector: n.sector }))) {
      throw fieldErrors({ 'school.notListed.sector': MESSAGES.place });
    }
    return {
      schoolId: null, key: schoolKeyOf({ code: n.code }), name: n.name, code: n.code,
      province: n.province, district: n.district, sector: n.sector, cell: n.cell, proposed: n,
    };
  }

  private peopleData(v: Pick<RegistrationInput, 'contact' | 'headTeacher' | 'coordinator'>) {
    return { ...contactData(v.contact), ...headTeacherData(v.headTeacher), ...coordinatorData(v.coordinator) };
  }

  /** The confirmation to the contact and the coordinator (one e-mail when they share an address), through the outbox. */
  private async confirmationEmails(
    v: RegistrationInput, reference: string, schoolName: string,
    edition: { name: string; competitionDate: Date | null; schoolInformation: string | null }, coordinatorAccountCreated = false,
  ) {
    // Owner 2026-12-08: the competition information, the tests 2 days before, and the public resource links to share.
    const { title, body } = confirmationEmail({
      schoolName, editionName: edition.name, reference,
      coordinatorName: `${v.coordinator.firstName} ${v.coordinator.lastName}`,
      counts: v.studentCounts, testDeliveryEmail: v.coordinator.testDeliveryEmail,
      competitionDate: edition.competitionDate, schoolInformation: edition.schoolInformation, coordinatorAccountCreated,
      siteUrl: emailSiteUrl(this.config.get<string>('APP_URL')),
    });
    const to = new Map<string, string>([[v.contact.email, v.contact.firstName]]);
    if (!to.has(v.coordinator.email)) to.set(v.coordinator.email, v.coordinator.firstName);
    // A button to the public resources (the template makes only the button a link; the text lists all three).
    for (const [email, firstName] of to) {
      await this.notifications.queueEmail(email, title, body, { firstName, link: RESOURCES_LINK, actionLabel: 'Open the competition resources' });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Editions (administrators)
  // ═══════════════════════════════════════════════════════════════════════════

  async editions() {
    const rows = await this.prisma.competitionEdition.findMany({ orderBy: { year: 'desc' }, include: { _count: { select: { registrations: true } } } });
    return { editions: rows.map((e) => this.editionOut(e, e._count.registrations)) };
  }

  private editionOut(e: {
    id: string; year: number; name: string; status: string; registrationOpensAt: Date; registrationClosesAt: Date; closedMessage: string | null;
    competitionDate: Date | null; schoolInformation: string | null; createdAt: Date; updatedAt: Date;
  }, registrations?: number) {
    return {
      id: e.id, year: e.year, name: e.name, status: e.status, registrationOpensAt: e.registrationOpensAt, registrationClosesAt: e.registrationClosesAt,
      closedMessage: e.closedMessage, competitionDate: e.competitionDate, schoolInformation: e.schoolInformation,
      registrationState: registrationState(e), message: editionMessage(e),
      ...(registrations !== undefined && { registrations }), createdAt: e.createdAt, updatedAt: e.updatedAt,
    };
  }

  async createEdition(
    dto: Required<Omit<EditionInput, 'closedMessage' | 'competitionDate' | 'schoolInformation'>> & Pick<EditionInput, 'closedMessage' | 'competitionDate' | 'schoolInformation'>,
    actor: AuthUser,
  ) {
    const opens = new Date(dto.registrationOpensAt), closes = new Date(dto.registrationClosesAt);
    if (!(closes > opens)) throw fieldErrors({ registrationClosesAt: 'Registration must close after it opens.' });
    const competitionDate = dto.competitionDate ? new Date(dto.competitionDate) : null;
    if (competitionDate && !(competitionDate > opens)) throw fieldErrors({ competitionDate: 'The competition must be after registration opens.' });
    if (dto.status === 'OPEN') await this.assertNoOtherOpen(null);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const e = await tx.competitionEdition.create({
          data: {
            year: dto.year, name: dto.name.trim(), status: dto.status, registrationOpensAt: opens, registrationClosesAt: closes,
            closedMessage: dto.closedMessage?.trim() || null, competitionDate, schoolInformation: dto.schoolInformation?.trim() || null,
            createdById: actor.id,
          },
        });
        await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_EDITION_CREATED', entity: 'CompetitionEdition', entityId: e.id, metadata: { year: e.year, status: e.status } }, tx);
        return this.editionOut(e, 0);
      });
    } catch (e) {
      if (isP2002(e)) throw await this.editionConflict(dto.year, dto.status, null);
      throw e;
    }
  }

  /** At most one OPEN edition (owner 2026-12-08; also a partial unique index): the public form and check always mean it. */
  private async assertNoOtherOpen(exceptId: string | null) {
    const other = await this.prisma.competitionEdition.findFirst({ where: { status: 'OPEN', ...(exceptId && { id: { not: exceptId } }) }, select: { name: true } });
    if (other) throw new AppError(HttpStatus.CONFLICT, 'ANOTHER_EDITION_OPEN', `${other.name} is open. Close it before opening another edition.`);
  }

  /** A unique-key clash on an edition write: the year, or (a concurrent write) the one-open-edition index. */
  private async editionConflict(year: number | undefined, status: string | undefined, exceptId: string | null) {
    if (year !== undefined) {
      const taken = await this.prisma.competitionEdition.findFirst({ where: { year, ...(exceptId && { id: { not: exceptId } }) }, select: { id: true } });
      if (taken) return new AppError(HttpStatus.CONFLICT, 'EDITION_YEAR_TAKEN', `There is already an edition for ${year}.`);
    }
    if (status === 'OPEN') return new AppError(HttpStatus.CONFLICT, 'ANOTHER_EDITION_OPEN', 'Another edition is open. Close it before opening another edition.');
    return new AppError(HttpStatus.CONFLICT, 'EDITION_YEAR_TAKEN', `There is already an edition for ${year}.`);
  }

  async updateEdition(id: string, dto: EditionInput, actor: AuthUser) {
    const before = await this.prisma.competitionEdition.findUnique({ where: { id } });
    if (!before) throw new AppError(HttpStatus.NOT_FOUND, 'EDITION_NOT_FOUND', 'This competition edition does not exist.');
    const opens = dto.registrationOpensAt ? new Date(dto.registrationOpensAt) : before.registrationOpensAt;
    const closes = dto.registrationClosesAt ? new Date(dto.registrationClosesAt) : before.registrationClosesAt;
    if (!(closes > opens)) throw fieldErrors({ registrationClosesAt: 'Registration must close after it opens.' });
    const competitionDate = dto.competitionDate === undefined ? before.competitionDate : dto.competitionDate ? new Date(dto.competitionDate) : null;
    if (competitionDate && !(competitionDate > opens)) throw fieldErrors({ competitionDate: 'The competition must be after registration opens.' });
    const data = {
      ...(dto.year !== undefined && { year: dto.year }), ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.status !== undefined && { status: dto.status }), registrationOpensAt: opens, registrationClosesAt: closes,
      ...(dto.closedMessage !== undefined && { closedMessage: dto.closedMessage?.trim() || null }),
      ...(dto.competitionDate !== undefined && { competitionDate }),
      ...(dto.schoolInformation !== undefined && { schoolInformation: dto.schoolInformation?.trim() || null }), updatedById: actor.id,
    };
    const changed = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
    if (dto.status === 'OPEN' && before.status !== 'OPEN') await this.assertNoOtherOpen(id);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const e = await tx.competitionEdition.update({ where: { id }, data });
        await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_EDITION_UPDATED', entity: 'CompetitionEdition', entityId: id, metadata: { fields: changed, status: e.status } }, tx);
        return this.editionOut(e);
      });
    } catch (e) {
      if (isP2002(e)) throw await this.editionConflict(dto.year, dto.status, id);
      throw e;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Registrations (administrators)
  // ═══════════════════════════════════════════════════════════════════════════

  private where(f: RegistrationFilters): Prisma.CompetitionRegistrationWhereInput {
    const and: Prisma.CompetitionRegistrationWhereInput[] = [];
    if (f.editionId) and.push({ editionId: f.editionId });
    if (f.status) and.push({ status: f.status });
    if (f.province) and.push({ schoolProvince: f.province });
    if (f.district) and.push({ schoolDistrict: f.district });
    if (f.schoolType) and.push({ schoolType: f.schoolType as (typeof SCHOOL_TYPES)[number] });
    if (f.flag === 'SCHOOL_NOT_LISTED') and.push({ schoolId: null });
    if (f.flag === 'LEVEL_MISMATCH') and.push(LEVEL_MISMATCH_WHERE);
    const words = (f.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
    for (const w of words) {
      const c = { contains: w, mode: 'insensitive' as const };
      and.push({ OR: [
        { reference: c }, { schoolName: c }, { schoolCode: { startsWith: w } }, { proposedSchoolCode: { startsWith: w } },
        { contactFirstName: c }, { contactLastName: c }, { contactEmail: c },
        { headTeacherFirstName: c }, { headTeacherLastName: c }, { headTeacherEmail: c },
        { coordinatorFirstName: c }, { coordinatorLastName: c }, { coordinatorEmail: c },
      ] });
    }
    return and.length ? { AND: and } : {};
  }

  async list(q: ListQuery) {
    const page = q.page ?? 1, limit = Math.min(q.limit ?? 20, 100);
    const where = this.where(q);
    const dir = q.order ?? (q.sort === 'schoolName' || q.sort === 'reference' ? 'asc' : 'desc');
    const field = ({ submittedAt: 'submittedAt', schoolName: 'schoolName', reference: 'reference', total: 'totalStudents' } as const)[q.sort ?? 'submittedAt'];
    const [rows, count] = await this.prisma.$transaction([
      this.prisma.competitionRegistration.findMany({
        where, include: REG_INCLUDE, orderBy: [{ [field]: dir }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
      }),
      this.prisma.competitionRegistration.count({ where }),
    ]);
    return paginated(rows.map((r) => this.row(r as RegRow)), count, page, limit);
  }

  private flagsOf(r: RegRow) {
    return registrationFlags({
      schoolId: r.schoolId, counts: countsOf(r), levels: r.school ? r.school.levels.map((l) => l.levelCode) : null,
      headTeacher: { email: r.headTeacherEmail, phone: r.headTeacherPhone }, coordinator: { email: r.coordinatorEmail, phone: r.coordinatorPhone },
    });
  }

  private row(r: RegRow) {
    return {
      id: r.id, reference: r.reference, status: r.status, edition: r.edition,
      school: { id: r.schoolId, name: r.schoolName, code: r.schoolCode, province: r.schoolProvince, district: r.schoolDistrict, sector: r.schoolSector },
      notListed: !r.schoolId, schoolType: r.schoolType,
      contactName: `${r.contactFirstName} ${r.contactLastName}`, coordinatorName: `${r.coordinatorFirstName} ${r.coordinatorLastName}`,
      studentCounts: countsOf(r), totalStudents: r.totalStudents, flags: this.flagsOf(r), submittedAt: r.submittedAt, updatedAt: r.updatedAt,
    };
  }

  async stats(editionId?: string) {
    const where: Prisma.CompetitionRegistrationWhereInput = editionId ? { editionId } : {};
    const [byStatus, byProvince, byDistrict, byType, sums, notListed, levelMismatch] = await Promise.all([
      this.prisma.competitionRegistration.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.competitionRegistration.groupBy({ by: ['schoolProvince'], where, _count: { _all: true }, _sum: { totalStudents: true }, orderBy: { schoolProvince: 'asc' } }),
      this.prisma.competitionRegistration.groupBy({ by: ['schoolProvince', 'schoolDistrict'], where, _count: { _all: true }, _sum: { totalStudents: true }, orderBy: [{ schoolProvince: 'asc' }, { schoolDistrict: 'asc' }] }),
      this.prisma.competitionRegistration.groupBy({ by: ['schoolType'], where, _count: { _all: true } }),
      this.prisma.competitionRegistration.aggregate({ where, _count: { _all: true }, _sum: { primaryP5P6: true, juniorS1S3: true, seniorS4S5: true, totalStudents: true } }),
      this.prisma.competitionRegistration.count({ where: { ...where, schoolId: null } }),
      this.prisma.competitionRegistration.count({ where: { AND: [where, LEVEL_MISMATCH_WHERE] } }),
    ]);
    return {
      total: sums._count._all,
      byStatus: Object.fromEntries(REGISTRATION_STATUSES.map((s) => [s, byStatus.find((b) => b.status === s)?._count._all ?? 0])),
      byProvince: byProvince.map((p) => ({ province: p.schoolProvince, count: p._count._all, students: p._sum.totalStudents ?? 0 })),
      byDistrict: byDistrict.map((d) => ({ province: d.schoolProvince, district: d.schoolDistrict, count: d._count._all, students: d._sum.totalStudents ?? 0 })),
      bySchoolType: Object.fromEntries(SCHOOL_TYPES.map((t) => [t, byType.find((b) => b.schoolType === t)?._count._all ?? 0])),
      students: {
        primaryP5P6: sums._sum.primaryP5P6 ?? 0, juniorS1S3: sums._sum.juniorS1S3 ?? 0, seniorS4S5: sums._sum.seniorS4S5 ?? 0, total: sums._sum.totalStudents ?? 0,
      },
      notListed, levelMismatch,
    };
  }

  private async load(id: string): Promise<RegRow> {
    const r = await this.prisma.competitionRegistration.findUnique({ where: { id }, include: REG_INCLUDE });
    if (!r) throw new AppError(HttpStatus.NOT_FOUND, 'REGISTRATION_NOT_FOUND', 'This registration does not exist.');
    return r as RegRow;
  }

  /** The full record (masked contacts and bank accounts without competitions.registrations.manage) and its history. */
  async detail(id: string, viewer: AuthUser) {
    const full = this.permissions.has(viewer, 'competitions.registrations.manage');
    const r = await this.load(id);
    const out = await this.detailOf(r, full);
    if (full) {
      await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'COMPETITION_REGISTRATION_VIEWED', entity: 'CompetitionRegistration', entityId: id, metadata: { reference: r.reference } });
    }
    return out;
  }

  private async detailOf(r: RegRow, full: boolean) {
    const email = (e: string) => (full ? e : maskEmail(e));
    const phone = (p: string) => (full ? p : maskPhone(p));
    const account = (n: string | null) => (full ? n : maskAccountNumber(n));
    const history = await this.prisma.competitionRegistrationStatusChange.findMany({ where: { registrationId: r.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const names = await this.names(history.map((h) => h.changedById));
    return {
      ...this.row(r),
      school: { ...this.row(r).school, cell: r.schoolCell, levels: r.school ? r.school.levels.map((l) => l.levelCode).sort() : null },
      proposedSchool: r.proposedSchoolCode !== null
        ? { name: r.proposedSchoolName, code: r.proposedSchoolCode, province: r.proposedProvince, district: r.proposedDistrict, sector: r.proposedSector, cell: r.proposedCell }
        : null,
      contact: { firstName: r.contactFirstName, lastName: r.contactLastName, email: email(r.contactEmail), phone: phone(r.contactPhone), role: r.contactRole, roleOther: r.contactRoleOther },
      headTeacher: { firstName: r.headTeacherFirstName, lastName: r.headTeacherLastName, email: email(r.headTeacherEmail), phone: phone(r.headTeacherPhone) },
      coordinator: {
        firstName: r.coordinatorFirstName, lastName: r.coordinatorLastName, email: email(r.coordinatorEmail), phone: phone(r.coordinatorPhone),
        testDeliveryEmail: email(r.coordinatorTestDeliveryEmail),
        // Filled from the school's primary teacher's LMS account ("Use our records").
        fromLmsAccount: !!r.coordinatorUserId,
        // Owner 2026-12-08: the coordinator in the LMS (a Teacher of this school, a Teacher elsewhere, another role, none).
        lmsAccount: await this.coordinators.stateOf(r),
      },
      schoolBank: r.schoolBankName ? { bankName: r.schoolBankName, accountNumber: account(r.schoolAccountNumber) } : null,
      coordinatorBank: r.coordinatorBankName ? { bankName: r.coordinatorBankName, accountNumber: account(r.coordinatorAccountNumber) } : null,
      comments: r.comments, additionalInfo: r.additionalInfo,
      masked: !full,
      history: history.map((h) => ({
        fromStatus: h.fromStatus, toStatus: h.toStatus, reason: h.reason,
        changedBy: h.changedById ? { id: h.changedById, name: names.get(h.changedById) ?? null } : null, at: h.createdAt,
      })),
    };
  }

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((i): i is string => !!i))];
    const users = unique.length ? await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, firstName: true, lastName: true } }) : [];
    return new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
  }

  async changeStatus(id: string, dto: { toStatus: RegistrationStatus; reason?: string }, actor: AuthUser) {
    const r = await this.load(id);
    const reason = dto.reason?.trim() || null;
    const problem = statusChangeProblem(r.status, dto.toStatus, reason);
    if (problem) {
      if (problem.toStatus) throw new AppError(HttpStatus.CONFLICT, 'STATUS_UNCHANGED', problem.toStatus);
      throw fieldErrors(problem);
    }
    await this.prisma.$transaction(async (tx) => {
      // Only from the status read: a concurrent change makes this one fail instead of writing a wrong history.
      const done = await tx.competitionRegistration.updateMany({ where: { id, status: r.status }, data: { status: dto.toStatus } });
      if (done.count !== 1) throw new AppError(HttpStatus.CONFLICT, 'INVALID_STATE_TRANSITION', 'The registration was changed by someone else. Refresh and try again.');
      await tx.competitionRegistrationStatusChange.create({ data: { registrationId: id, fromStatus: r.status, toStatus: dto.toStatus, reason, changedById: actor.id } });
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_REGISTRATION_STATUS_CHANGED', entity: 'CompetitionRegistration', entityId: id,
        metadata: { reference: r.reference, fromStatus: r.status, toStatus: dto.toStatus },
      }, tx);
    });
    // Owner 2026-12-08: an approved registration links a coordinator who is already a Teacher to the school.
    if (dto.toStatus === 'APPROVED') await this.coordinators.linkExistingOnApproval(id, actor);
    return this.detailOf(await this.load(id), true);
  }

  /** An Administrator's correction: the same rules as the public form; audited with the changed field NAMES only. */
  async correct(id: string, body: unknown, actor: AuthUser) {
    const { value, errors } = readCorrection(body, await this.banking.banks());
    if (!value) throw fieldErrors(errors);
    const r = await this.load(id);
    const data: Prisma.CompetitionRegistrationUpdateInput = {};
    if (value.contact) Object.assign(data, contactData(value.contact));
    if (value.headTeacher) Object.assign(data, headTeacherData(value.headTeacher));
    if (value.coordinator) Object.assign(data, coordinatorData(value.coordinator));
    if (value.schoolType) data.schoolType = value.schoolType;
    if ('schoolBank' in value) Object.assign(data, { schoolBankName: value.schoolBank?.bankName ?? null, schoolAccountNumber: value.schoolBank?.accountNumber ?? null });
    if ('coordinatorBank' in value) Object.assign(data, { coordinatorBankName: value.coordinatorBank?.bankName ?? null, coordinatorAccountNumber: value.coordinatorBank?.accountNumber ?? null });
    if (value.studentCounts) Object.assign(data, { ...value.studentCounts, totalStudents: total(value.studentCounts) });
    if ('comments' in value) data.comments = value.comments ?? null;
    if ('additionalInfo' in value) data.additionalInfo = value.additionalInfo ?? null;
    const changed = Object.keys(data).filter((k) => (r as Record<string, unknown>)[k] !== (data as Record<string, unknown>)[k]).sort();
    if (!changed.length) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGES', 'Nothing was changed: the values are the same as before.');
    await this.prisma.$transaction(async (tx) => {
      await tx.competitionRegistration.update({ where: { id }, data });
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_REGISTRATION_CORRECTED', entity: 'CompetitionRegistration', entityId: id,
        metadata: { reference: r.reference, fields: changed },
      }, tx);
    });
    return this.detailOf(await this.load(id), true);
  }

  /**
   * Owner 2026-12-09: an Administrator removes a registration for good (the school asked, or it was made by mistake), so
   * the school can register again for that edition. The registration and its status history are deleted (database
   * cascade); the audit log keeps the reference, the edition, the school, the status, the counts and the reason typed.
   * A Teacher account made for the coordinator stays (it is an LMS account like any other). The reference is never reused.
   */
  async remove(id: string, reason: string, actor: AuthUser) {
    const why = (reason ?? '').trim();
    if (why.length < 3) throw fieldErrors({ reason: 'Give the reason (at least 3 characters).' });
    const r = await this.load(id);
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.competitionRegistration.deleteMany({ where: { id } });
      if (done.count !== 1) throw new AppError(HttpStatus.NOT_FOUND, 'REGISTRATION_NOT_FOUND', 'This registration does not exist.');
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_REGISTRATION_REMOVED', entity: 'CompetitionRegistration', entityId: id,
        metadata: {
          reference: r.reference, editionId: r.editionId, schoolId: r.schoolId, schoolCode: r.schoolCode, schoolName: r.schoolName,
          status: r.status, totalStudents: r.totalStudents, reason: why,
        },
      }, tx);
    });
    return { removed: true, reference: r.reference };
  }

  /** Link a not-listed registration to a directory school (its proposed values are kept for history). */
  async linkSchool(id: string, schoolId: string, actor: AuthUser) {
    const r = await this.load(id);
    if (r.schoolId) throw new AppError(HttpStatus.CONFLICT, 'SCHOOL_ALREADY_LINKED', 'This registration is already for a school in the directory.');
    const s = await this.prisma.school.findFirst({
      where: { id: schoolId, ...PUBLIC_SCHOOL_WHERE }, select: { id: true, name: true, code: true, province: true, district: true, sector: true, cell: true },
    });
    if (!s) throw new AppError(HttpStatus.NOT_FOUND, 'SCHOOL_NOT_FOUND', 'This school is not in the directory.');
    const key = schoolKeyOf({ schoolId: s.id });
    const other = await this.prisma.competitionRegistration.findFirst({ where: { editionId: r.editionId, schoolKey: key, id: { not: id } }, select: { submittedAt: true } });
    if (other) throw alreadyRegistered(r.edition.name, other.submittedAt);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.competitionRegistration.update({
          where: { id },
          data: {
            schoolId: s.id, schoolKey: key, schoolName: s.name, schoolCode: s.code,
            schoolProvince: s.province ?? '', schoolDistrict: s.district ?? '', schoolSector: s.sector ?? '', schoolCell: s.cell,
          },
        });
        await this.audit.log({
          actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_REGISTRATION_SCHOOL_LINKED', entity: 'CompetitionRegistration', entityId: id,
          metadata: { reference: r.reference, schoolId: s.id },
        }, tx);
      });
    } catch (e) {
      if (isP2002(e)) throw alreadyRegistered(r.edition.name, new Date());
      throw e;
    }
    // The school is known now: the coordinator's account (none yet), or the link of an existing Teacher (when approved).
    await this.coordinators.createForRegistration(id);
    if (r.status === 'APPROVED') await this.coordinators.linkExistingOnApproval(id, actor);
    return this.detailOf(await this.load(id), true);
  }

  /** CSV or Excel of the filtered registrations, full values (competitions.registrations.manage). */
  async export(filters: RegistrationFilters, format: 'csv' | 'xlsx', actor: AuthUser): Promise<{ filename: string; contentType: string; data: Buffer | string }> {
    const rows = (await this.prisma.competitionRegistration.findMany({
      where: this.where(filters), include: REG_INCLUDE, orderBy: [{ editionId: 'asc' }, { sequence: 'asc' }],
    })) as RegRow[];
    const edition = filters.editionId ? await this.prisma.competitionEdition.findUnique({ where: { id: filters.editionId }, select: { year: true } }) : null;
    const filename = `competition-registrations-${edition?.year ?? 'all'}.${format}`;
    const headers = [
      'Reference', 'Edition', 'Status', 'Submitted at', 'School', 'School code', 'Not listed', 'Province', 'District', 'Sector', 'Cell', 'School type',
      'Contact first name', 'Contact last name', 'Contact e-mail', 'Contact phone', 'Contact role',
      'Head teacher first name', 'Head teacher last name', 'Head teacher e-mail', 'Head teacher phone',
      'Coordinator first name', 'Coordinator last name', 'Coordinator e-mail', 'Coordinator phone', 'Test delivery e-mail',
      'School bank', 'School account number', 'Coordinator bank', 'Coordinator account number',
      'Estimated students P4–P6', 'Estimated students S1–S3', 'Estimated students S4–S5', 'Estimated total students', 'Flags', 'Comments', 'Additional information',
    ];
    const data = rows.map((r) => [
      r.reference, r.edition.name, r.status, r.submittedAt, r.schoolName, r.schoolCode, !r.schoolId ? 'Yes' : 'No',
      r.schoolProvince, r.schoolDistrict, r.schoolSector, r.schoolCell, r.schoolType,
      r.contactFirstName, r.contactLastName, r.contactEmail, r.contactPhone, r.contactRole === 'OTHER' ? `OTHER: ${r.contactRoleOther ?? ''}` : r.contactRole,
      r.headTeacherFirstName, r.headTeacherLastName, r.headTeacherEmail, r.headTeacherPhone,
      r.coordinatorFirstName, r.coordinatorLastName, r.coordinatorEmail, r.coordinatorPhone, r.coordinatorTestDeliveryEmail,
      r.schoolBankName, r.schoolAccountNumber, r.coordinatorBankName, r.coordinatorAccountNumber,
      r.primaryP5P6, r.juniorS1S3, r.seniorS4S5, r.totalStudents, this.flagsOf(r).join(' '), r.comments, r.additionalInfo,
    ]);
    const usedFilters = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== ''));
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_REGISTRATIONS_EXPORTED', entity: 'CompetitionRegistration', entityId: null,
      metadata: { format, filters: { ...usedFilters, ...(usedFilters.q !== undefined && { q: '(search text)' }) }, rows: rows.length },
    });
    if (format === 'csv') return { filename, contentType: 'text/csv; charset=utf-8', data: toCsv(headers, data) };
    const xlsx = await renderXlsx({
      title: 'Competition registrations', description: null, source: 'Competitions › Registrations',
      filters: Object.entries(usedFilters).map(([k, v]) => `${k}: ${k === 'q' ? '(search text)' : String(v)}`),
      generatedBy: actor.username, generatedAt: new Date(), headers, rows: data, summary: [],
    });
    return { filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: xlsx };
  }
}

/** Registrations whose directory school lists its levels and lacks one that a count above 0 needs. */
const LEVEL_MISMATCH_WHERE: Prisma.CompetitionRegistrationWhereInput = {
  AND: [
    { school: { levels: { some: {} } } },
    { OR: (Object.keys(COUNT_LEVELS) as (keyof Counts)[]).map((k) => ({ [k]: { gt: 0 }, school: { levels: { none: { levelCode: COUNT_LEVELS[k] } } } })) },
  ],
};

function alreadyRegistered(editionName: string, submittedAt: Date) {
  return new AppError(HttpStatus.CONFLICT, 'ALREADY_REGISTERED',
    `This school is already registered for ${editionName}. Use 'Check registered schools' to see its status, or contact ROF to change details.`,
    { submittedAt });
}

const total = (c: Counts) => c.primaryP5P6 + c.juniorS1S3 + c.seniorS4S5;
const countsOf = (r: Counts) => ({ primaryP5P6: r.primaryP5P6, juniorS1S3: r.juniorS1S3, seniorS4S5: r.seniorS4S5 });

function bankData(v: Pick<RegistrationInput, 'schoolBank' | 'coordinatorBank'>) {
  return {
    schoolBankName: v.schoolBank?.bankName ?? null, schoolAccountNumber: v.schoolBank?.accountNumber ?? null,
    coordinatorBankName: v.coordinatorBank?.bankName ?? null, coordinatorAccountNumber: v.coordinatorBank?.accountNumber ?? null,
  };
}

const contactData = (c: RegistrationInput['contact']) => ({
  contactFirstName: c.firstName, contactLastName: c.lastName, contactEmail: c.email, contactPhone: c.phone,
  contactRole: c.role, contactRoleOther: c.roleOther,
});
const headTeacherData = (h: RegistrationInput['headTeacher']) => ({
  headTeacherFirstName: h.firstName, headTeacherLastName: h.lastName, headTeacherEmail: h.email, headTeacherPhone: h.phone,
});
const coordinatorData = (c: RegistrationInput['coordinator']) => ({
  coordinatorFirstName: c.firstName, coordinatorLastName: c.lastName, coordinatorEmail: c.email, coordinatorPhone: c.phone,
  coordinatorTestDeliveryEmail: c.testDeliveryEmail,
  // The LMS account the details came from ("Use our records"); a typed or corrected coordinator has none.
  coordinatorUserId: c.userId ?? null,
});
