/**
 * The approved individual-override list (plan §6.3, approved 2026-11-09).
 * Lives in code and changes only by reviewed PR.
 *
 *   TEACHER                       GRANT students.viewProfile (P1-11, school scope:
 *                                 only with an active school assignment; also
 *                                 manageable by Administrators — TEACHER_DELEGATIONS);
 *                                 DENY any default permission
 *                                 (GRANT assignments.prepare was removed on 2026-11-14:
 *                                 it needed a course × division TeacherAssignment,
 *                                 which does not exist, so it was always refused;
 *                                 GRANT students.viewProgress and submissions.submitOnBehalf —
 *                                 teacher course homework — were removed on 2026-12-02 (owner): an
 *                                 older override of either is no longer applied)
 *   HEAD_COACH                    GRANT users.impersonate (view as Students, Teachers and Coaches only,
 *                                 read only; global scope, the rank rule in view-as.rules.ts — owner 2026-11-23)
 *   STUDENT, MENTOR, HEAD_COACH   DENY any default permission
 *   ADMIN                         DENY any default permission
 *   SUPER_ADMIN                   nothing
 *
 * Never grantable to anyone, even if this list were edited: NEVER_GRANTABLE
 * (reviews.grade, results.*, submissions.distribute, users.manageAdmins,
 * permissions.*, settings.manageSystem).
 */
import { NEVER_GRANTABLE, ROLE_GRANTS, grantsForRole, type AppRole, type Permission, type ScopeKind } from './permissions.js';

export type OverrideEffectValue = 'GRANT' | 'DENY';

export const GRANTABLE: Readonly<Partial<Record<AppRole, readonly Permission[]>>> = {
  // Predefined e-mails (owner 2026-12-09): an Administrator chooses who may send them — any Coach, Head Coach, ROF Staff
  // or Teacher, one by one (Administrators have it by default; students never).
  TEACHER: ['students.viewProfile', 'emails.sendPredefined', 'emails.sendToGroups'],
  // Camp selection only (owner 2026-12-27): a chosen Coach, Head Coach or ROF Staff selects students for a camp.
  MENTOR: ['emails.sendPredefined', 'emails.sendToGroups', 'campInvitations.select'],
  // View as, read only (owner 2026-11-23): never to Students, Teachers or Coaches.
  // Camp invitations (owner 2026-12-06): sending to chosen ROF Staff and Head Coaches. Never to everyone in a role.
  // Administrators manage and send by default since 2026-12-11 (permissions.ts): nothing to grant them.
  HEAD_COACH: ['users.impersonate', 'campInvitations.send', 'emails.sendPredefined', 'emails.sendToGroups', 'campInvitations.select'],
  ROF_STAFF: ['users.impersonate', 'campInvitations.send', 'emails.sendPredefined', 'emails.sendToGroups', 'campInvitations.select'],
};

/** GRANTs that apply everywhere (no course × division, no school): limited by their own rules instead. */
export const GLOBAL_GRANTS: readonly Permission[] = ['users.impersonate', 'campInvitations.manage', 'campInvitations.send', 'campInvitations.select', 'emails.sendPredefined', 'emails.sendToGroups'];

/**
 * Teacher delegations (P1-11): the GRANTs an Administrator may also give or revoke
 * (users.manageTeachers), besides the Super Admin. School scope — the teacher's
 * active school assignments, checked by the service on every request.
 */
export const TEACHER_DELEGATIONS: readonly Permission[] = ['students.viewProfile'];

/** The scope a GRANT override applies at: school for teacher delegations, global for GLOBAL_GRANTS, course × division otherwise. */
export function grantScopeOf(permission: string): ScopeKind {
  if ((TEACHER_DELEGATIONS as readonly string[]).includes(permission)) return 'school';
  return (GLOBAL_GRANTS as readonly string[]).includes(permission) ? 'global' : 'courseDivision';
}
export const DENIABLE_ROLES: readonly AppRole[] = ['STUDENT', 'TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN'];

/** Why this override is not allowed for a role, or null when the policy allows it (scope is checked separately). */
export function overrideRefusal(role: string, permission: string, effect: OverrideEffectValue): string | null {
  if (grantsForRole(role) === undefined) return 'unknown role';
  if (role === 'SUPER_ADMIN') return 'no override applies to a Super Administrator';
  if (effect === 'GRANT') {
    if ((NEVER_GRANTABLE as readonly string[]).includes(permission)) return 'never grantable';
    const allowed = GRANTABLE[role as AppRole] ?? [];
    return (allowed as readonly string[]).includes(permission) ? null : 'not on the approved GRANT list for this role';
  }
  if (effect === 'DENY') {
    if (!DENIABLE_ROLES.includes(role as AppRole)) return 'DENY not allowed for this role';
    return permission in ROLE_GRANTS[role as AppRole] ? null : 'not a default permission of this role';
  }
  return 'unknown effect';
}
