/**
 * AccessService — the single place that answers "may this user touch content
 * in course C for division D?".
 *
 * Content (resources, assignments, discussions) is scoped to a
 * (course × division) pair:
 *
 *   ADMIN   — every scope.
 *   MENTOR  — the scopes they are actively assigned to (MentorAssignment) AND, by default (owner 2026-11-23), every
 *             course of every programme they belong to, at every level the course is offered in — unless an
 *             Administrator or the programme's Head Coach took that away (CoachProgrammeRestriction COURSES).
 *             Grading distribution stays with the explicit assignments (SubmissionsService.distribute).
 *   HEAD_COACH — the same, for course × division assignments an Administrator
 *             created for them (H4); never resource management (H6).
 *   STUDENT — only their own division, and only for PUBLISHED courses.
 *
 * Students who are out of scope get 404 (existence is not revealed);
 * mentors get 403 with an explicit code. Any other role gets least privilege:
 * 404 for a record, 403 ROLE_NOT_SUPPORTED for a list (see roles.ts).
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service.js';
import { AppError } from '../errors/app-error.js';
import type { AuthUser } from '../auth-user.js';
import type { CoachCapability, Prisma } from '../../generated/prisma/client.js';
import { COURSE_WORK_ROLES, isAdmin, isCoach, isCourseWorker, isHeadCoach, isStudent, isTeacher, unsupportedRole, isRofStaff } from './roles.js';

export interface Scope {
  courseId:   string;
  divisionId: string;
}

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** Active (course, division) pairs a coach or Head Coach (H4) is assigned to. */
  async mentorScopes(mentorId: string): Promise<Scope[]> {
    return this.prisma.mentorAssignment.findMany({
      where:  { mentorId, isActive: true, mentor: { role: { in: [...COURSE_WORK_ROLES] } } },
      select: { courseId: true, divisionId: true },
    });
  }

  /**
   * The programmes in which a COACH (MENTOR) holds a programme-wide capability (owner 2026-11-23): their ACTIVE programme
   * memberships, minus the ones where it was taken away (an active CoachProgrammeRestriction). Anyone else: none. Read
   * fresh on every call.
   */
  async coachProgrammes(user: Pick<AuthUser, 'id' | 'role'>, capability: CoachCapability): Promise<string[]> {
    if (user.role !== 'MENTOR') return [];
    const rows = await this.prisma.programmeMembership.findMany({
      where: {
        userId: user.id, isActive: true, user: { role: 'MENTOR' },
        discipline: { coachRestrictions: { none: { coachId: user.id, capability, liftedAt: null } } },
      },
      select: { disciplineId: true }, orderBy: { disciplineId: 'asc' },
    });
    return rows.map((r) => r.disciplineId);
  }

  /**
   * Every (course, division) pair a coach or Head Coach works in: their explicit assignments and, for a Coach, every
   * course of the programmes they hold COURSES in, at every level the course is ACTIVELY offered in.
   */
  async courseScopes(user: Pick<AuthUser, 'id' | 'role'>): Promise<Scope[]> {
    const [explicit, programmes] = await Promise.all([this.mentorScopes(user.id), this.coachProgrammes(user, 'COURSES')]);
    if (!programmes.length) return explicit;
    const offered = await this.prisma.courseDivision.findMany({
      where: { isActive: true, course: { disciplineId: { in: programmes } } }, select: { courseId: true, divisionId: true },
    });
    const seen = new Set(explicit.map((s) => `${s.courseId}:${s.divisionId}`));
    return [...explicit, ...offered.filter((o) => !seen.has(`${o.courseId}:${o.divisionId}`))];
  }

  /** May this coach / Head Coach work in this scope: an explicit assignment, or (Coach) their programme's course offered there. */
  async hasCourseScope(user: Pick<AuthUser, 'id' | 'role'>, scope: Scope): Promise<boolean> {
    if (await this.isAssignedMentor(user.id, scope)) return true;
    const programmes = await this.coachProgrammes(user, 'COURSES');
    if (!programmes.length) return false;
    return (await this.prisma.courseDivision.count({
      where: { courseId: scope.courseId, divisionId: scope.divisionId, isActive: true, course: { disciplineId: { in: programmes } } },
    })) > 0;
  }

  /** An EXPLICIT (course, division) assignment (grading distribution and reviewers use only these). */
  async isAssignedMentor(mentorId: string, scope: Scope): Promise<boolean> {
    const found = await this.prisma.mentorAssignment.findFirst({
      where:  { mentorId, courseId: scope.courseId, divisionId: scope.divisionId, isActive: true, mentor: { role: { in: [...COURSE_WORK_ROLES] } } },
      select: { id: true },
    });
    return found !== null;
  }

  /** The student's division, or an error if the profile is incomplete. */
  studentDivision(user: AuthUser): string {
    if (!user.divisionId) {
      throw new AppError(HttpStatus.FORBIDDEN, 'NO_DIVISION', 'Your account has no division. Contact an administrator.');
    }
    return user.divisionId;
  }

  /** May the user READ content in this scope? */
  async assertCanView(user: AuthUser, scope: Scope): Promise<void> {
    switch (user.role) {
      case 'ADMIN':
      case 'SUPER_ADMIN':
        return;
      case 'MENTOR':
      case 'HEAD_COACH':
      case 'ROF_STAFF':
        if (await this.hasCourseScope(user, scope)) return;
        throw notAssigned();
      case 'STUDENT': {
        if (user.divisionId !== scope.divisionId) throw new NotFoundException('Not found.');
        const course = await this.prisma.course.findUnique({
          where:  { id: scope.courseId },
          select: { status: true, divisionOfferings: { where: { divisionId: scope.divisionId, isActive: true }, select: { id: true } } },
        });
        if (course?.status !== 'PUBLISHED') throw new NotFoundException('Not found.');
        // Only a course the student's division offers (administrator-managed divisions, 2026-11-22).
        if (course.divisionOfferings.length === 0) throw new NotFoundException('Not found.');
        return;
      }
      default:
        throw new NotFoundException('Not found.');
    }
  }

  /** May the user CREATE/EDIT content in this scope? (admin or assigned mentor) */
  async assertCanManage(user: AuthUser, scope: Scope): Promise<void> {
    if (isAdmin(user)) return;
    if (isCoach(user) && (await this.hasCourseScope(user, scope))) return;
    throw notAssigned();
  }

  /** Course-worker variant: admins are NOT allowed (e.g. preparing assignments). Coaches and assigned Head Coaches (H4). */
  async assertMentorOf(user: AuthUser, scope: Scope): Promise<void> {
    if (isCourseWorker(user) && (await this.hasCourseScope(user, scope))) return;
    throw notAssigned();
  }

  /**
   * Prisma `where` fragment restricting a list to the scopes a user can see.
   * Returns `undefined` for admins (no restriction). Any other role is
   * refused — in particular it never inherits coach scope from
   * MentorAssignment rows left over from an earlier role.
   */
  async scopeFilter(user: AuthUser): Promise<Record<string, unknown> | undefined> {
    if (isAdmin(user)) return undefined;
    if (isStudent(user)) {
      // Published courses the student's division offers (administrator-managed divisions, 2026-11-22).
      const divisionId = this.studentDivision(user);
      return { divisionId, course: { status: 'PUBLISHED', divisionOfferings: { some: { divisionId, isActive: true } } } };
    }
    if (isCourseWorker(user)) {
      const scopes = await this.courseScopes(user);
      // No scopes → match nothing.
      if (scopes.length === 0) return { id: { in: [] } };
      return { OR: scopes.map((s) => ({ courseId: s.courseId, divisionId: s.divisionId })) };
    }
    throw unsupportedRole();
  }

  // ─── Programme scope helpers (P1-07, plan §7.2; decision K8) ──────────────
  // Used by Head Coach scope (P1-10) and, later, Teacher scope (P1-11) — never
  // by student or coach access above: student access stays division-based,
  // coach access MentorAssignment-based.

  /**
   * The programmes a Head Coach heads: their ACTIVE memberships, read fresh on
   * every call (a change by an Administrator applies on the next request).
   * Anyone who is not a HEAD_COACH heads nothing — a membership row alone never
   * makes a user a head (role changes to/from HEAD_COACH end memberships).
   */
  async headedProgrammes(user: AuthUser): Promise<string[]> {
    // ROF Staff (owner 2026-12-03): every programme, including one added after the role was given.
    if (isRofStaff(user)) return (await this.prisma.discipline.findMany({ select: { id: true }, orderBy: { id: 'asc' } })).map((d) => d.id);
    if (isHeadCoach(user)) return this.programmesOf(user.id);
    return [];
  }

  /**
   * Programme scope of a caller for programme-scoped administration:
   * `'all'` for administrators, the headed programmes for a Head Coach; any
   * other role is refused (least privilege).
   */
  async programmeScope(user: AuthUser): Promise<'all' | string[]> {
    if (isAdmin(user)) return 'all';
    if (isHeadCoach(user)) return this.headedProgrammes(user);
    throw unsupportedRole();
  }

  // ─── Teacher school scope (P1-11) ───────────────────────────────────────────

  /** The schools a Teacher is ACTIVELY assigned to, read fresh on every call; nobody else has any. */
  async teacherSchools(user: AuthUser): Promise<string[]> {
    if (isTeacher(user)) {
      const rows = await this.prisma.teacherSchoolAssignment.findMany({
        where: { teacherId: user.id, isActive: true }, select: { schoolId: true }, orderBy: { schoolId: 'asc' },
      });
      return rows.map((r) => r.schoolId);
    }
    return [];
  }

  /**
   * `User` filter: APPROVED and ACTIVATED (e-mail verified) student accounts of these
   * schools (none → matches nobody). Used by every Teacher student view — list, profile,
   * (formerly also progress and submit on behalf, removed 2026-12-02) (P1-11): an unapproved or unactivated student is never
   * shown to, or acted on by, a teacher. Automatic discovery (owner, 2026-11-21): the
   * student's CURRENT claim (not superseded) names one of these same schools and is
   * PENDING or VERIFIED — a student who registered with the school's code is found at once,
   * with no Administrator step; a REJECTED or REVOKED claim never counts. Both school
   * conditions are required (the account's school and its current claim).
   */
  schoolStudentsFilter(schoolIds: readonly string[]): Prisma.UserWhereInput {
    return schoolStudentsWhere(schoolIds);
  }

  /** 404 unless the caller's programme scope includes this programme (HC-A: others are not revealed). */
  async assertProgrammeInScope(user: AuthUser, disciplineId: string): Promise<void> {
    const scope = await this.programmeScope(user);
    if (scope !== 'all' && !scope.includes(disciplineId)) throw new NotFoundException('Programme not found.');
  }

  /** The programmes (discipline ids) a user is an ACTIVE member of. */
  async programmesOf(userId: string): Promise<string[]> {
    const rows = await this.prisma.programmeMembership.findMany({
      where:   { userId, isActive: true },
      select:  { disciplineId: true },
      orderBy: { disciplineId: 'asc' },
    });
    return rows.map((r) => r.disciplineId);
  }

  /** Whether the user is an ACTIVE member of this programme. */
  async isProgrammeMember(userId: string, disciplineId: string): Promise<boolean> {
    const found = await this.prisma.programmeMembership.findFirst({
      where:  { userId, disciplineId, isActive: true },
      select: { id: true },
    });
    return found !== null;
  }

  /** `User` filter: active members of any of these programmes (none → matches nobody). */
  programmeMembersFilter(disciplineIds: readonly string[]): Prisma.UserWhereInput {
    if (disciplineIds.length === 0) return { id: { in: [] } };
    return { programmeMemberships: { some: { disciplineId: { in: [...disciplineIds] }, isActive: true } } };
  }

  /** `Course` filter: courses belonging to any of these programmes (none → matches nothing). */
  programmeCoursesFilter(disciplineIds: readonly string[]): Prisma.CourseWhereInput {
    if (disciplineIds.length === 0) return { id: { in: [] } };
    return { disciplineId: { in: [...disciplineIds] } };
  }
}

/** 403 for a programme-scoped action outside what the caller's role may do (plan §10.1 error code). */
export function scopeForbidden(message: string, details?: unknown) {
  return new AppError(HttpStatus.FORBIDDEN, 'SCOPE_FORBIDDEN', message, details);
}

function notAssigned() {
  return new AppError(
    HttpStatus.FORBIDDEN,
    'NOT_ASSIGNED_TO_SCOPE',
    'You are not assigned to this course for this level. Ask an administrator or your Head Coach to assign you.',
  );
}

/**
 * The claim statuses that make a student a member of a school for its teachers (owner, 2026-11-21: automatic discovery
 * by school code): the current claim, PENDING or VERIFIED. REJECTED and REVOKED never count. The SQL copies of this rule
 * (marking-store.ts, results-store.ts) use the same two values.
 */
export const SCHOOL_MEMBER_CLAIMS = ['PENDING', 'VERIFIED'] as const;

/** See AccessService.schoolStudentsFilter (usable inside a transaction without the service). */
export function schoolStudentsWhere(schoolIds: readonly string[]): Prisma.UserWhereInput {
  if (schoolIds.length === 0) return { id: { in: [] } };
  return {
    role: 'STUDENT', isApproved: true, activatedAt: { not: null }, schoolId: { in: [...schoolIds] },
    schoolAffiliations: { some: { supersededAt: null, status: { in: [...SCHOOL_MEMBER_CLAIMS] }, schoolId: { in: [...schoolIds] } } },
  };
}
