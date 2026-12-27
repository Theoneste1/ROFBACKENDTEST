import type { ActiveOverride, AuthUser } from '../common/auth-user.js';
import { DENIABLE_ROLES, GRANTABLE, overrideRefusal } from './override-policy.js';
import { PermissionService } from './permission.service.js';
import { APP_ROLES, NEVER_GRANTABLE, PERMISSIONS, ROLE_GRANTS } from './permissions.js';

describe('approved override list (plan §6.3)', () => {
  it('GRANT: the P1-11 teacher delegation students.viewProfile for TEACHER (assignments.prepare removed 2026-11-14; course homework removed 2026-12-02); users.impersonate for HEAD_COACH only (view as, 2026-11-23)', () => {
    // Predefined e-mails (owner 2026-12-09): sending, to a chosen Teacher, Coach, Head Coach or ROF Staff.
    const TEACHER_GRANTS = ['students.viewProfile', 'emails.sendPredefined', 'emails.sendToGroups'];
    // Camp selection only (owner 2026-12-27): to a chosen Coach, Head Coach or ROF Staff.
    const COACH_GRANTS = ['emails.sendPredefined', 'emails.sendToGroups', 'campInvitations.select'];
    // Camp invitations (owner 2026-12-06): sending to chosen Head Coaches and ROF Staff. Administrators manage and send by
    // default since 2026-12-11: nothing to grant them.
    const HEAD_COACH_GRANTS = ['users.impersonate', 'campInvitations.send', 'emails.sendPredefined', 'emails.sendToGroups', 'campInvitations.select'];
    const ADMIN_GRANTS: string[] = [];
    // ROF Staff (owner 2026-12-03): as a Head Coach.
    expect(GRANTABLE).toEqual({ TEACHER: TEACHER_GRANTS, MENTOR: COACH_GRANTS, HEAD_COACH: HEAD_COACH_GRANTS, ROF_STAFF: HEAD_COACH_GRANTS });
    for (const role of APP_ROLES) {
      for (const p of PERMISSIONS) {
        const ok = (role === 'TEACHER' && TEACHER_GRANTS.includes(p)) || (role === 'MENTOR' && COACH_GRANTS.includes(p))
          || ((role === 'HEAD_COACH' || role === 'ROF_STAFF') && HEAD_COACH_GRANTS.includes(p))
          || (role === 'ADMIN' && ADMIN_GRANTS.includes(p));
        expect([role, p, overrideRefusal(role, p, 'GRANT') === null]).toEqual([role, p, ok]);
      }
    }
  });

  it('users.impersonate (view as) is never grantable to a Student, Teacher or Coach; deniable for Administrators', () => {
    for (const role of ['STUDENT', 'TEACHER', 'MENTOR']) expect(overrideRefusal(role, 'users.impersonate', 'GRANT')).not.toBeNull();
    expect(overrideRefusal('ADMIN', 'users.impersonate', 'DENY')).toBeNull();
    expect(overrideRefusal('SUPER_ADMIN', 'users.impersonate', 'DENY')).not.toBeNull();
  });

  it('never-grantable permissions are refused for every role', () => {
    for (const role of APP_ROLES) for (const p of NEVER_GRANTABLE) expect(overrideRefusal(role, p, 'GRANT')).not.toBeNull();
  });

  it('DENY: any default permission of TEACHER, STUDENT, COACH, HEAD_COACH, ADMIN — nothing for SUPER_ADMIN', () => {
    expect([...DENIABLE_ROLES].sort()).toEqual(['ADMIN', 'HEAD_COACH', 'MENTOR', 'ROF_STAFF', 'STUDENT', 'TEACHER']);
    for (const role of APP_ROLES) {
      for (const p of PERMISSIONS) {
        const ok = role !== 'SUPER_ADMIN' && p in ROLE_GRANTS[role];
        expect([role, p, overrideRefusal(role, p, 'DENY') === null]).toEqual([role, p, ok]);
      }
    }
  });

  it.each(['UNKNOWN_ROLE', '', '__proto__'])('an unknown role (%j) gets nothing', (role) => {
    expect(overrideRefusal(role, 'courses.view', 'DENY')).not.toBeNull();
    expect(overrideRefusal(role, 'assignments.prepare', 'GRANT')).not.toBeNull();
  });
});

describe('override evaluation in PermissionService.effective (plan §6.4)', () => {
  const service = new PermissionService({ mentorScopes: async () => [], headedProgrammes: async () => [] } as never);
  const NOW = new Date('2026-11-10T12:00:00Z');
  const o = (permission: string, effect: 'GRANT' | 'DENY', expiresAt: Date | null = null, extra: Partial<ActiveOverride> = {}): ActiveOverride =>
    ({ id: 'o', permission, effect, courseId: null, divisionId: null, expiresAt, ...extra });
  const user = (role: string, overrides: ActiveOverride[]) => ({ id: 'u', username: 'u', role, divisionId: null, gradeLevel: null, overrides }) as AuthUser;

  it('DENY removes a role default; without overrides nothing changes', () => {
    expect(service.has(user('STUDENT', []), 'submissions.submit')).toBe(true);
    expect(service.has(user('STUDENT', [o('submissions.submit', 'DENY')]), 'submissions.submit')).toBe(false);
    expect(service.has(user('STUDENT', [o('submissions.submit', 'DENY')]), 'courses.view')).toBe(true);
  });

  it('expiry is evaluated at the moment of the decision (an expired entry never applies, whatever was loaded)', () => {
    const deny = [o('submissions.submit', 'DENY', new Date(NOW.getTime() + 1000))];
    expect(service.effective(user('STUDENT', deny), NOW).has('submissions.submit')).toBe(false);
    expect(service.effective(user('STUDENT', deny), new Date(NOW.getTime() + 1000)).has('submissions.submit')).toBe(true);   // at expiresAt
    expect(service.effective(user('STUDENT', deny), new Date(NOW.getTime() + 5000)).has('submissions.submit')).toBe(true);
  });

  it('GRANT applies only where the approved list allows it (teacher delegations, school scope)', () => {
    expect(service.scopeOf(user('TEACHER', [o('students.viewProfile', 'GRANT')]), 'students.viewProfile')).toBe('school');
    // assignments.prepare is no longer grantable to a Teacher (2026-11-14): even a stored row is ignored.
    expect(service.has(user('TEACHER', [o('assignments.prepare', 'GRANT', null, { courseId: 'c', divisionId: 'd' })]), 'assignments.prepare')).toBe(false);
    // not listed / never grantable / wrong role → ignored even if such a row existed
    expect(service.has(user('MENTOR', [o('users.manage', 'GRANT')]), 'users.manage')).toBe(false);
    expect(service.has(user('TEACHER', [o('reviews.grade', 'GRANT')]), 'reviews.grade')).toBe(false);
    expect(service.has(user('STUDENT', [o('assignments.prepare', 'GRANT')]), 'assignments.prepare')).toBe(false);
  });

  it('view as: a Head Coach GRANT of users.impersonate applies everywhere (global); an Administrator DENY removes it', () => {
    expect(service.has(user('HEAD_COACH', []), 'users.impersonate')).toBe(false);
    expect(service.scopeOf(user('HEAD_COACH', [o('users.impersonate', 'GRANT')]), 'users.impersonate')).toBe('global');
    expect(service.has(user('MENTOR', [o('users.impersonate', 'GRANT')]), 'users.impersonate')).toBe(false);
    expect(service.has(user('ADMIN', []), 'users.impersonate')).toBe(true);
    expect(service.has(user('ADMIN', [o('users.impersonate', 'DENY')]), 'users.impersonate')).toBe(false);
  });

  it('no override ever applies to a SUPER_ADMIN or an unknown role; RS1 still holds for administrators', () => {
    const sa = user('SUPER_ADMIN', [o('users.manage', 'DENY'), o('reviews.grade', 'GRANT')]);
    expect(service.has(sa, 'users.manage')).toBe(true);
    expect(service.has(sa, 'reviews.grade')).toBe(false);
    expect(service.effective(user('UNKNOWN_ROLE', [o('courses.view', 'GRANT')])).size).toBe(0);
    expect(service.has(user('ADMIN', [o('assignments.prepare', 'GRANT')]), 'assignments.prepare')).toBe(false);
    // ADMIN may be DENIED a default.
    expect(service.has(user('ADMIN', [o('users.manage', 'DENY')]), 'users.manage')).toBe(false);
  });

  it('GET /me/permissions: a DENY removes the permission from the list and the override is shown', async () => {
    const r = await service.describe(user('STUDENT', [o('submissions.submit', 'DENY')]));
    expect(r.permissions).not.toContain('submissions.submit');
    expect(r.permissions).toContain('courses.view');
    expect(r.overrides).toEqual([{ permission: 'submissions.submit', effect: 'DENY', courseId: null, divisionId: null, expiresAt: null }]);
  });
});
