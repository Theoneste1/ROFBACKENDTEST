/**
 * A Teacher's view of their students (P1-11; owner decisions 2026-11-10; TS-1…TS-6 2026-11-18). Visible: approved,
 * activated students whose current school claim (PENDING or VERIFIED; owner 2026-11-21: automatic discovery by school
 * code) is one of the teacher's ACTIVE schools, or explicitly ASSIGNED to the teacher by an Administrator
 * (teacher-scope.ts) — read fresh on each request; any other student → 404 (not revealed). The summary also counts
 * those whose school ROF has not verified yet (pendingVerification; they are among the visible students).
 * A delegation applies to a visible student only when its student scope covers them (SCHOOL / ASSIGNED / SELECTED):
 * otherwise 403 DELEGATION_NOT_FOR_STUDENT.
 *
 *   list      students.viewScoped (Teacher default): name, username, grade, division, school
 *   profile   students.viewProfile (delegation): + account and enrolment status
 * (Teacher course homework — a student's assignment progress and submitting work for them — was removed, owner 2026-12-02.)
 *
 * Never returned: e-mail, phone, home location, grades, marks, feedback. No
 * route here changes a student's account or password (those need users.manage*,
 * which no teacher holds and no override can grant).
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { AccessService } from '../common/access/access.service.js';
import { isTeacher, unsupportedRole } from '../common/access/roles.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { pageArgs, paginated } from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ListTeacherStudentsDto } from './dto/teacher.dto.js';
import { TEACHER_DELEGATIONS } from '../auth/override-policy.js';
import { activeGrantsOf, delegationCovers, teacherStudentsWhere, visibilityOf, visibleAssignedStudentsWhere, visibleSchoolStudentsWhere } from './teacher-scope.js';

/** The delegation, by the short name the list returns. */
const DELEGATION_KEYS = { 'students.viewProfile': 'viewProfile' } as const;

/**
 * The default list (students.viewScoped): name, username, profile picture, grade, division, school — nothing else. The
 * picture (owner 2026-11-27) is served by GET /users/:id/avatar, which lets the Teachers of the student's school see it.
 */
const STUDENT_SELECT = {
  id: true, username: true, firstName: true, lastName: true, avatarUrl: true, gradeLevel: true,
  division: { select: { id: true, code: true, name: true } },
  school:   { select: { id: true, name: true, location: true } },
} as const;

@Injectable()
export class TeacherStudentsService {
  constructor(
    private readonly prisma:       PrismaService,
    private readonly access:       AccessService,
  ) {}

  /** The caller's schools; only Teachers have any (others: 403 ROLE_NOT_SUPPORTED). */
  private async schools(user: AuthUser): Promise<string[]> {
    if (isTeacher(user)) return this.access.teacherSchools(user);
    throw unsupportedRole();
  }

  /**
   * A student visible to the teacher (404 otherwise) whom the route's delegation covers (403
   * DELEGATION_NOT_FOR_STUDENT otherwise: a delegation limited to assigned or selected students).
   */
  private async requireStudent(user: AuthUser, studentId: string, permission: (typeof TEACHER_DELEGATIONS)[number]) {
    const schools = await this.schools(user);
    const student = await this.prisma.user.findFirst({
      where:  { id: studentId, ...teacherStudentsWhere(user.id, schools) },
      select: { ...STUDENT_SELECT, divisionId: true, isActive: true, isApproved: true, activatedAt: true, createdAt: true, lastLoginAt: true },
    });
    if (!student) throw new NotFoundException('Student not found.');
    const seen = (await visibilityOf(this.prisma, user.id, schools, [studentId])).get(studentId) ?? { viaSchool: false, viaAssignment: false };
    const grants = await activeGrantsOf(this.prisma, user.id, [permission]);
    if (!delegationCovers(grants, { id: studentId, ...seen })) {
      throw new AppError(HttpStatus.FORBIDDEN, 'DELEGATION_NOT_FOR_STUDENT', 'Your permission does not cover this student.', { permission });
    }
    return student;
  }

  async list(user: AuthUser, q: ListTeacherStudentsDto) {
    const schools = await this.schools(user);
    if (q.schoolId && !schools.includes(q.schoolId)) throw new NotFoundException('School not found.');
    const { page, limit, skip, take } = pageArgs(q);
    const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
    const inScope = q.access === 'SCHOOL' ? visibleSchoolStudentsWhere(q.schoolId ? [q.schoolId] : schools)
      : q.access === 'ASSIGNED' ? visibleAssignedStudentsWhere(user.id, schools)
      : teacherStudentsWhere(user.id, q.schoolId ? [q.schoolId] : schools);
    const where: Prisma.UserWhereInput = {
      AND: [
        inScope,
        ...(q.schoolId ? [{ schoolId: q.schoolId }] : []),
        ...(q.gradeLevel ? [{ gradeLevel: q.gradeLevel }] : []),
        ...(contains ? [{ OR: [{ firstName: contains }, { lastName: contains }, { username: contains }] }] : []),
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, select: STUDENT_SELECT, skip, take, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }] }),
      this.prisma.user.count({ where }),
    ]);
    // How the teacher sees each student and what each delegation lets them do for that student.
    const seen = await visibilityOf(this.prisma, user.id, schools, rows.map((r) => r.id));
    const grants = await activeGrantsOf(this.prisma, user.id, TEACHER_DELEGATIONS);
    return paginated(rows.map((r) => {
      const v = seen.get(r.id) ?? { viaSchool: false, viaAssignment: false };
      const can = Object.fromEntries(TEACHER_DELEGATIONS.map((p) => [
        DELEGATION_KEYS[p as keyof typeof DELEGATION_KEYS], delegationCovers(grants.filter((g) => g.permission === p), { id: r.id, ...v }),
      ]));
      return { ...r, access: { school: v.viaSchool, assigned: v.viaAssignment }, can };
    }), total, page, limit);
  }

  /**
   * Counts for My Students: students the teacher sees (through the schools, through assignments) and, among those of
   * their schools, how many ROF has not verified yet (pendingVerification).
   */
  async summary(user: AuthUser) {
    const schools = await this.schools(user);
    const [viaSchool, viaAssignment, visible, pendingVerification] = await Promise.all([
      this.prisma.user.count({ where: visibleSchoolStudentsWhere(schools) }),
      this.prisma.user.count({ where: visibleAssignedStudentsWhere(user.id, schools) }),
      this.prisma.user.count({ where: teacherStudentsWhere(user.id, schools) }),
      schools.length === 0 ? 0 : this.prisma.studentSchoolAffiliation.count({
        where: { schoolId: { in: schools }, supersededAt: null, status: 'PENDING', student: { role: 'STUDENT', accountStatus: 'ACTIVE' } },
      }),
    ]);
    return { schools: schools.length, students: visible, viaSchool, viaAssignment, pendingVerification };
  }

  /**
   * The teacher's own schools (active assignments) and their role at each (owner decision 2026-11-19): PRIMARY — the
   * school's designated main contact — or SECONDARY. The same rights either way. Never another teacher's details.
   */
  async mySchools(user: AuthUser) {
    const schools = await this.schools(user);
    if (schools.length === 0) return [];
    const rows = await this.prisma.teacherSchoolAssignment.findMany({
      where: { teacherId: user.id, isActive: true, schoolId: { in: schools } },
      select: {
        id: true, role: true, createdAt: true,
        school: { select: { id: true, code: true, name: true, location: true, district: true, sector: true } },
      },
      orderBy: [{ school: { name: 'asc' } }, { id: 'asc' }],
    });
    return rows.map((r) => ({ assignmentId: r.id, role: r.role, since: r.createdAt, school: r.school }));
  }

  async profile(user: AuthUser, studentId: string) {
    const s = await this.requireStudent(user, studentId, 'students.viewProfile');
    const enrolment = await this.prisma.studentEnrollment.findFirst({
      where:   { studentId, academicYear: { isCurrent: true } },
      select:  { status: true, gradeLevel: true, academicYear: { select: { id: true, name: true } } },
    });
    return {
      id: s.id, username: s.username, firstName: s.firstName, lastName: s.lastName, gradeLevel: s.gradeLevel,
      division: s.division, school: s.school,
      account: { isActive: s.isActive, isApproved: s.isApproved, activated: s.activatedAt !== null, registeredAt: s.createdAt, lastLoginAt: s.lastLoginAt },
      currentEnrolment: enrolment,
    };
  }
}
