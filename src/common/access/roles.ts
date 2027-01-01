/**
 * Positive role checks (Phase 1, P1-03).
 *
 * Every decision based on the CALLER's role names the roles it serves and
 * refuses anything else. There is no implicit "otherwise admin" and no
 * "not a student, so staff": a role these helpers do not know (for example a
 * role added to the database before its access has been designed) gets least
 * privilege — 404 for a specific record, 403 ROLE_NOT_SUPPORTED for a
 * role-dependent list or view.
 *
 * src/common/access/role-checks.spec.ts scans the code for caller-role
 * decisions that fall through to a non-refusing default.
 */
import { HttpStatus } from '@nestjs/common';

import { AppError } from '../errors/app-error.js';

type Caller = { role: string };

/**
 * Administrator authority: ADMIN, or SUPER_ADMIN (which holds every administrative
 * permission, plan §8.1). Never a grading path — grading requires isCoach, the
 * reviews.grade permission and the RS1 guard rule, none of which administrators pass.
 */
export const isAdmin   = (u: Caller): boolean => u.role === 'ADMIN' || u.role === 'SUPER_ADMIN';
/** Only the Super Administrator (P1-08): managing ADMIN / SUPER_ADMIN accounts, step-up promotion. */
export const isSuperAdmin = (u: Caller): boolean => u.role === 'SUPER_ADMIN';
/**
 * Report personal data (owner 2027-01-01: "add all so I can use them in my reports"): date of birth, phone numbers and
 * home place in custom reports — every Administrator (bank details and parental forms stay the Super Admin's).
 */
export const seesPersonalData = (u: Caller): boolean => u.role === 'ADMIN' || u.role === 'SUPER_ADMIN';
export const isCoach   = (u: Caller): boolean => u.role === 'MENTOR';
export const isStudent = (u: Caller): boolean => u.role === 'STUDENT';
/** Teacher (P1-11): school-scoped views; further capabilities only by individual delegation. */
export const isTeacher = (u: Caller): boolean => u.role === 'TEACHER';
/**
 * The Head Coach roles: HEAD_COACH (the programmes they head) and ROF_STAFF (owner 2026-12-03: "same as a Head Coach",
 * in every programme — their memberships cover every programme, see programme-membership.ts).
 */
export const HEAD_COACH_ROLES = ['HEAD_COACH', 'ROF_STAFF'] as const;
export const isHeadCoachRole = (role: string | null | undefined): boolean => role === 'HEAD_COACH' || role === 'ROF_STAFF';
/** Head Coach (P1-10): programme-scoped authority only (plan §7.2, HC-A). ROF Staff are Head Coaches of every programme. */
export const isHeadCoach = (u: Caller): boolean => isHeadCoachRole(u.role);
/** ROF Staff (owner 2026-12-03): a Head Coach of every programme. */
export const isRofStaff = (u: Caller): boolean => u.role === 'ROF_STAFF';
/**
 * Roles that do course work (view their scopes, prepare assignments, grade)
 * through an active MentorAssignment: Coaches, and Head Coaches whose assignment
 * was created by an Administrator (H4, P1-10 — only Administrators can create one).
 */
export const COURSE_WORK_ROLES = ['MENTOR', 'HEAD_COACH', 'ROF_STAFF'] as const;
export const isCourseWorker = (u: Caller): boolean => u.role === 'MENTOR' || isHeadCoachRole(u.role);
/** Administrators or course workers — for course-work views that then apply the caller's scope. */
export const isCourseStaff = (u: Caller): boolean => isAdmin(u) || isCourseWorker(u);
/** Staff = ADMIN or MENTOR, named explicitly — never "not a student". */
export const isStaff   = (u: Caller): boolean => isAdmin(u) || isCoach(u);

/** 403 for a role that has no access to a role-dependent list or view. */
export const unsupportedRole = (): AppError =>
  new AppError(HttpStatus.FORBIDDEN, 'ROLE_NOT_SUPPORTED', 'Your account type does not have access to this resource yet.');
