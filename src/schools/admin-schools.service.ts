/**
 * School administration (PR B; owner-approved 2026-11-11). schools.manage: Administrators and
 * Super Admins.
 *
 *   create     the ONLY way a school record is created in the application (invitations, CSV
 *              imports and registration never create one). Rwanda: a place from the official
 *              directory and an optional official code (6 digits, first digit = province).
 *              Another country (ISO 3166-1 alpha-2): a location, never a code.
 *   update     the id never changes, so students, claims and their verification status,
 *              enrolments, submissions and Teacher assignments are unaffected.
 *   setActive  deactivation keeps every existing record and Teacher access; it only refuses new
 *              claims, registrations and Teacher assignments (school-usage.ts). Reactivation
 *              restores that eligibility; history is never rewritten.
 *
 * Every change and its audit record are written in one transaction. The code is unique (409
 * SCHOOL_CODE_TAKEN, also when two requests race). Names are not (school directory S1, M12):
 * official names are kept exactly as published and several schools may share one. A school with
 * the same normalised name in the same district (Rwanda; or with no district recorded) or the same
 * country is a POSSIBLE_DUPLICATE (409) unless the request confirms it; the confirmation is
 * audited. The duplicate check and the write run under an advisory lock on the normalised name,
 * so two concurrent requests cannot both pass the check.
 *
 * PR D: the rules live in school-validation.ts (shared with the bulk import), and every write
 * takes its locks through schoolLockPlan / lockSchoolKeys (school-locks.ts): the edited school's
 * row first, then sorted name locks, then sorted code locks.
 *
 * S1: every write first takes the directory lock in shared mode (lockSchoolDirectory), so a
 * directory sync (exclusive) never runs alongside a school write.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { pageArgs, paginated, type PaginationQueryDto } from '../common/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateSchoolDto, ListAdminSchoolsDto, SetSchoolActiveDto, UpdateSchoolDto, VerifySchoolDto } from './dto/admin-school.dto.js';
import { lockSchoolDirectory, lockSchoolKeys, schoolLockPlan } from './school-locks.js';
import { RWANDA } from './school-rules.js';
import { schoolInactive } from './school-usage.js';
import {
  assertCodeFree, assertSchoolPlace, codeTaken, EDITABLE, findPossibleDuplicates, newSchoolRecord, possibleDuplicateError, schoolNameKey, schoolSnapshot, validateSchoolFields,
  type DuplicateCandidate, type Editable, type SchoolFields,
} from './school-validation.js';
import { NOT_ARCHIVED } from '../users/not-archived.js';

type Tx = Prisma.TransactionClient;
type Place = SchoolFields;

const SCHOOL_SELECT = {
  id: true, name: true, code: true, countryCode: true, province: true, district: true, sector: true,
  location: true, ownership: true, source: true, isActive: true, createdAt: true, updatedAt: true,
  cell: true, village: true, accommodation: true, lastSourceSyncAt: true, lastVerifiedAt: true,
  createdBy: { select: { id: true, username: true } },
  lastVerifiedBy: { select: { id: true, username: true } },
} as const;

/** The filters of GET /admin/schools (and of the SCHOOL bulk selection): one where clause for both. */
export function schoolListWhere(q: SchoolListFilter): Prisma.SchoolWhereInput {
  const and: Prisma.SchoolWhereInput[] = [];
  const contactOf = (type: 'EMAIL' | 'PHONE', has: boolean) =>
    and.push({ contacts: { [has ? 'some' : 'none']: { type, removedAt: null } } });
  if (q.hasEmail !== undefined) contactOf('EMAIL', q.hasEmail);
  if (q.hasPhone !== undefined) contactOf('PHONE', q.hasPhone);
  if (q.contact) {
    // Phones are stored as E.164 (+250788…) but people type 0788 757 447: match the digits after the leading 0 as well.
    const digits = q.contact.replace(/[\s()-]/g, '');
    const terms = [...new Set([q.contact, digits, /^0\d{8,}$/.test(digits) ? digits.slice(1) : digits])];
    and.push({ contacts: { some: { removedAt: null, OR: terms.flatMap((t) => [
      { value: { contains: t, mode: 'insensitive' as const } }, { rawValue: { contains: t, mode: 'insensitive' as const } },
    ]) } } });
  }
  // Its own condition: `programme` (an id) uses the same relation.
  if (q.programmeCategory) and.push({ programmes: { some: { programme: { category: q.programmeCategory } } } });
  return {
    ...(and.length > 0 && { AND: and }),
    ...(q.cell && { cell: { equals: q.cell, mode: 'insensitive' } }),
    ...(q.village && { village: { equals: q.village, mode: 'insensitive' } }),
    ...(q.ownership && { ownership: q.ownership }),
    ...(q.q && { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { startsWith: q.q } }] }),
    ...(q.countryCode && { countryCode: q.countryCode }),
    ...(q.province && { province: q.province }),
    ...(q.district && { district: q.district }),
    ...(q.sector && { sector: q.sector }),
    ...(q.isActive !== undefined && { isActive: q.isActive }),
    ...(q.source && { source: q.source }),
    ...(q.accommodation && { accommodation: q.accommodation }),
    ...(q.hasCode !== undefined && { code: q.hasCode ? { not: null } : null }),
    ...(q.level && { levels: { some: { levelCode: q.level } } }),
    ...(q.programme && { programmes: { some: { programmeId: q.programme } } }),
    ...(q.hasSourceIssues !== undefined && {
      sourceRecords: q.hasSourceIssues ? { some: { issueCount: { gt: 0 } } } : { none: { issueCount: { gt: 0 } } },
    }),
  };
}

/** The list filters (ListAdminSchoolsDto without paging and sorting). */
export type SchoolListFilter = Omit<ListAdminSchoolsDto, 'page' | 'limit' | 'sort' | 'order'>;
/** Bulk context: the operation id, written into the audit row like the USER bulk actions do. */
export interface SchoolChangeCtx { operationId?: string }

@Injectable()
export class AdminSchoolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit:  AuditService,
  ) {}

  // ─── Reading ────────────────────────────────────────────────────────────────

  async list(q: ListAdminSchoolsDto) {
    const { page, limit, skip, take } = pageArgs(q);
    const where = schoolListWhere(q);
    const select = { ...SCHOOL_SELECT, _count: { select: { students: true } } } as const;
    const order = q.order ?? 'asc';
    let rows: Array<Prisma.SchoolGetPayload<{ select: typeof select }>>;
    let total: number;
    if (q.sort === 'verifiedStudents') {
      // Sorted by the number of current VERIFIED claims (schools table, 2026-11-19): the filtered schools' ids, then ONE
      // query that joins their grouped verified counts and returns the requested page in order (no per-school query).
      const ids = (await this.prisma.school.findMany({ where, select: { id: true } })).map((r) => r.id);
      total = ids.length;
      const pageIds = ids.length === 0 ? [] : (await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT s."id"
          FROM "School" s
          LEFT JOIN (SELECT "schoolId", count(*) AS n FROM "StudentSchoolAffiliation"
                      WHERE "supersededAt" IS NULL AND "status" = 'VERIFIED' AND "schoolId" = ANY(${ids}::text[])
                      GROUP BY "schoolId") v ON v."schoolId" = s."id"
         WHERE s."id" = ANY(${ids}::text[])
         ORDER BY COALESCE(v.n, 0) ${order === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`}, s."name" ASC, s."id" ASC
         LIMIT ${take} OFFSET ${skip}`).map((r) => r.id);
      const found = await this.prisma.school.findMany({ where: { id: { in: pageIds } }, select });
      const byId = new Map(found.map((r) => [r.id, r]));
      rows = pageIds.map((id) => byId.get(id)!).filter(Boolean);
    } else {
      [rows, total] = await this.prisma.$transaction([
        this.prisma.school.findMany({ where, skip, take, orderBy: [{ name: order }, { id: order }], select }),
        this.prisma.school.count({ where }),
      ]);
    }
    const ids = rows.map((r) => r.id);
    const [verified, primaries] = ids.length === 0 ? [[], []] : await Promise.all([
      this.prisma.studentSchoolAffiliation.groupBy({
        by: ['schoolId'], where: { schoolId: { in: ids }, supersededAt: null, status: 'VERIFIED' }, _count: { _all: true },
      }),
      // The school's primary teacher (owner decision 2026-11-19): at most one active PRIMARY link per school.
      this.prisma.teacherSchoolAssignment.findMany({
        where: { schoolId: { in: ids }, isActive: true, role: 'PRIMARY' },
        select: { schoolId: true, teacher: { select: { id: true, username: true, firstName: true, lastName: true } } },
      }),
    ]);
    const verifiedBy = new Map(verified.map((v) => [v.schoolId, v._count._all]));
    const primaryBy = new Map(primaries.map((p) => [p.schoolId, p.teacher]));
    return paginated(
      rows.map(({ _count, ...s }) => ({
        ...s, students: _count.students, verifiedStudents: verifiedBy.get(s.id) ?? 0, primaryTeacher: primaryBy.get(s.id) ?? null,
      })),
      total, page, limit,
    );
  }

  async get(id: string) {
    const school = await this.prisma.school.findUnique({ where: { id }, select: SCHOOL_SELECT });
    if (!school) throw new NotFoundException('School not found.');
    return { ...school, counts: await this.impact(this.prisma, id) };
  }

  /** The school's students, each with the status of their current claim for THIS school (null: none). */
  async students(id: string, q: PaginationQueryDto) {
    const school = await this.prisma.school.findUnique({ where: { id }, select: { id: true } });
    if (!school) throw new NotFoundException('School not found.');
    const { page, limit, skip, take } = pageArgs(q);
    const where: Prisma.UserWhereInput = { schoolId: id, role: 'STUDENT', ...NOT_ARCHIVED };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where, skip, take, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
        select: {
          id: true, username: true, firstName: true, lastName: true, gradeLevel: true, isActive: true, isApproved: true,
          division: { select: { id: true, code: true, name: true } },
          schoolAffiliations: { where: { supersededAt: null }, take: 1, select: { id: true, schoolId: true, status: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    return paginated(rows.map(({ schoolAffiliations: [claim], ...u }) => ({
      ...u,
      claim: claim && claim.schoolId === id ? { id: claim.id, status: claim.status } : null,
    })), total, page, limit);
  }

  // ─── Creating ───────────────────────────────────────────────────────────────

  async create(dto: CreateSchoolDto, caller: CallerCtx) {
    const place = this.placeFor({
      name: dto.name, countryCode: dto.countryCode ?? RWANDA, code: dto.code ?? null,
      province: dto.province ?? null, district: dto.district ?? null, sector: dto.sector ?? null,
      location: dto.location ?? null, ownership: dto.ownership ?? null,
      cell: dto.cell ?? null, village: dto.village ?? null, accommodation: dto.accommodation ?? null,
    });
    const key = this.nameKey(place.name!);

    return this.write(async (tx) => {
      await lockSchoolDirectory(tx, 'shared');
      await lockSchoolKeys(tx, schoolLockPlan([{ before: null, after: { ...place, isActive: true } }]));
      await this.assertDirectoryPlace(tx, place);
      if (place.code) await this.assertCodeFree(tx, place.code, null);
      const candidates = await this.possibleDuplicates(tx, key, place, null);
      this.assertNoDuplicate(candidates, dto.confirmPossibleDuplicate);

      const school = await tx.school.create({ data: newSchoolRecord(place, key, caller.id), select: SCHOOL_SELECT });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'CREATE_SCHOOL', entity: 'School', entityId: school.id,
        metadata: {
          school: this.snapshot(school),
          ...(candidates.length && { confirmedPossibleDuplicate: true, possibleDuplicates: candidates.map((c) => c.id) }),
        },
      }, tx);
      return school;
    });
  }

  // ─── Editing ────────────────────────────────────────────────────────────────

  async update(id: string, dto: UpdateSchoolDto, caller: CallerCtx) {
    return this.write(async (tx) => {
      await lockSchoolDirectory(tx, 'shared');
      const current = await this.lockSchool(tx, id);
      const before: Place = Object.fromEntries(EDITABLE.map((k) => [k, current[k] ?? null])) as Place;
      const requested = Object.fromEntries(EDITABLE.filter((k) => dto[k] !== undefined).map((k) => [k, dto[k] ?? null]));
      const after = this.placeFor({ ...before, ...requested } as Place, { legacy: current.source === 'LEGACY' });
      const changes = Object.fromEntries(EDITABLE.filter((k) => after[k] !== before[k]).map((k) => [k, { from: before[k], to: after[k] }]));
      if (Object.keys(changes).length === 0) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGES', 'Nothing to change: every field already has this value.');
      }
      const changed = (k: Editable) => k in changes;
      if (before.code && !after.code) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'SCHOOL_CODE_REQUIRED', 'A school code cannot be removed.');
      }
      const directoryChange = (['name', 'countryCode', 'province', 'district', 'sector', 'cell', 'village'] as const).some(changed);
      if (!dto.reason && (changed('code') || (current.source === 'OFFICIAL_LIST' && directoryChange))) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED',
          'A reason is required to set or change a school code, or to change the name, country or place (including cell and village) of an official-directory school.');
      }

      const key = this.nameKey(after.name!);
      await lockSchoolKeys(tx, schoolLockPlan([{
        before: { ...before, isActive: current.isActive }, after: { ...after, isActive: current.isActive },
      }]));
      if ((['countryCode', 'province', 'district', 'sector', 'code'] as const).some(changed)) await this.assertDirectoryPlace(tx, after);
      if (changed('code')) await this.assertCodeFree(tx, after.code!, id);
      const candidates = changed('name') || changed('district') || changed('countryCode')
        ? await this.possibleDuplicates(tx, key, after, id)
        : [];
      this.assertNoDuplicate(candidates, dto.confirmPossibleDuplicate);

      // A verification is of the name and place that were checked: changing them clears it.
      const clearsVerification = current.lastVerifiedAt !== null && (['name', 'location', 'countryCode', 'province', 'district', 'sector', 'cell', 'village'] as const).some(changed);
      const school = await tx.school.update({
        where: { id },
        data: {
          ...(requested as Prisma.SchoolUncheckedUpdateInput), ...(changed('name') && { nameKey: key }),
          ...(clearsVerification && { lastVerifiedAt: null, lastVerifiedById: null }),
        },
        select: SCHOOL_SELECT,
      });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'UPDATE_SCHOOL', entity: 'School', entityId: id,
        metadata: {
          changes, reason: dto.reason ?? null, ...(clearsVerification && { verificationCleared: true }),
          ...(candidates.length && { confirmedPossibleDuplicate: true, possibleDuplicates: candidates.map((c) => c.id) }),
        },
      }, tx);
      return school;
    });
  }

  // ─── Verifying ──────────────────────────────────────────────────────────────

  /** Record an administrator's check of the school (active Rwandan schools only); audited. */
  async verify(id: string, dto: VerifySchoolDto, caller: CallerCtx) {
    return this.write((tx) => this.verifyInTx(tx, id, dto, caller));
  }

  /** verify() inside the caller's transaction (also each record of a SCHOOL bulk verify; ctx.operationId audited). */
  async verifyInTx(tx: Tx, id: string, dto: VerifySchoolDto, caller: CallerCtx, ctx: SchoolChangeCtx = {}) {
    const current = await this.lockSchool(tx, id);
    if (!current.isActive) throw schoolInactive(id);
    if (current.countryCode !== RWANDA) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'SCHOOL_DIRECTORY_RWANDA_ONLY', 'Only schools of the Rwandan directory are verified.');
    }
    const school = await tx.school.update({
      where: { id }, data: { lastVerifiedAt: new Date(), lastVerifiedById: caller.id }, select: SCHOOL_SELECT,
    });
    await this.audit.log({
      actorId: caller.id, actorRole: caller.role, action: 'VERIFY_SCHOOL', entity: 'School', entityId: id,
      metadata: {
        note: dto.note ?? null, previousVerifiedAt: current.lastVerifiedAt, code: current.code, source: current.source,
        ...(ctx.operationId && { operationId: ctx.operationId }),
      },
    }, tx);
    return school;
  }

  // ─── Deactivating / reactivating ────────────────────────────────────────────

  /**
   * The row lock (FOR UPDATE) waits for every claim, verification and Teacher assignment in
   * progress for this school (they hold FOR SHARE); after this commits, new ones are refused.
   * Setting the state it already has changes nothing and writes no audit record.
   */
  async setActive(id: string, dto: SetSchoolActiveDto, caller: CallerCtx) {
    return this.write((tx) => this.setActiveInTx(tx, id, dto, caller));
  }

  /** setActive() inside the caller's transaction (also each record of a SCHOOL bulk activate / deactivate). */
  async setActiveInTx(tx: Tx, id: string, dto: SetSchoolActiveDto, caller: CallerCtx, ctx: SchoolChangeCtx = {}) {
    await lockSchoolDirectory(tx, 'shared');
    const current = await this.lockSchool(tx, id);
    const fields = { name: current.name, code: current.code, countryCode: current.countryCode, district: current.district };
    await lockSchoolKeys(tx, schoolLockPlan([{
      before: { ...fields, isActive: current.isActive }, after: { ...fields, isActive: dto.isActive },
    }]));
    const impact = await this.impact(tx, id);
    if (current.isActive === dto.isActive) {
      return { school: await tx.school.findUniqueOrThrow({ where: { id }, select: SCHOOL_SELECT }), changed: false, impact };
    }
    const school = await tx.school.update({ where: { id }, data: { isActive: dto.isActive }, select: SCHOOL_SELECT });
    await this.audit.log({
      actorId: caller.id, actorRole: caller.role, action: dto.isActive ? 'SCHOOL_REACTIVATED' : 'SCHOOL_DEACTIVATED',
      entity: 'School', entityId: id,
      metadata: {
        reason: dto.reason, previous: { isActive: current.isActive }, next: { isActive: dto.isActive }, impact,
        ...(ctx.operationId && { operationId: ctx.operationId }),
      },
    }, tx);
    return {
      school, changed: true, impact,
      ...(!dto.isActive && {
        warning: 'Existing students, verified claims, enrolments and Teacher access are kept. ' +
          'The school accepts no new registrations, claims, verifications or Teacher assignments until reactivated.',
      }),
    };
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  /** One transaction; a unique-constraint race on the code becomes the specific 409. */
  private async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && /code/i.test(JSON.stringify(err.meta ?? {}))) {
        throw codeTaken();
      }
      throw err;
    }
  }

  private async lockSchool(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM "School" WHERE "id" = ${id} FOR UPDATE`;
    const school = await tx.school.findUnique({
      where: { id },
      select: {
        name: true, countryCode: true, code: true, province: true, district: true, sector: true, location: true, ownership: true,
        cell: true, village: true, accommodation: true, source: true, isActive: true, lastVerifiedAt: true,
      },
    });
    if (!school) throw new NotFoundException('School not found.');
    return school;
  }

  private nameKey(name: string) {
    return schoolNameKey(name);
  }

  private placeFor(p: Place, opts: { legacy?: boolean } = {}): Place {
    return validateSchoolFields(p, opts);
  }

  private assertDirectoryPlace(tx: Tx, p: Place) {
    return assertSchoolPlace(tx, p);
  }

  private assertCodeFree(tx: Tx, code: string, exceptId: string | null) {
    return assertCodeFree(tx, code, exceptId);
  }

  private possibleDuplicates(tx: Tx, key: string, p: Place, exceptId: string | null) {
    return findPossibleDuplicates(tx, key, p, exceptId);
  }

  private assertNoDuplicate(candidates: DuplicateCandidate[], confirmed?: boolean) {
    if (candidates.length && !confirmed) throw possibleDuplicateError(candidates);
  }

  /** What deactivating (or reactivating) the school touches — none of it is changed. */
  private async impact(db: Pick<Tx, 'user' | 'studentSchoolAffiliation' | 'teacherSchoolAssignment' | 'studentEnrollment'>, id: string) {
    // One after another: inside a transaction they share one connection.
    const students                 = await db.user.count({ where: { schoolId: id, role: 'STUDENT' } });
    const verifiedStudents         = await db.studentSchoolAffiliation.count({ where: { schoolId: id, supersededAt: null, status: 'VERIFIED' } });
    const pendingClaims            = await db.studentSchoolAffiliation.count({ where: { schoolId: id, supersededAt: null, status: 'PENDING' } });
    const activeTeacherAssignments = await db.teacherSchoolAssignment.count({ where: { schoolId: id, isActive: true } });
    const enrolments               = await db.studentEnrollment.count({ where: { schoolId: id } });
    return { students, verifiedStudents, pendingClaims, activeTeacherAssignments, enrolments };
  }

  private snapshot(s: Record<string, unknown>) {
    return schoolSnapshot(s);
  }
}
