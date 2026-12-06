import { APP_ROLES } from '../auth/permissions.js';
import { PORTAL_OF, hiddenListProblems, isAppRole, normalizeHidden, protectedMenus } from './sidebar-visibility.rules.js';

describe('Sidebar Menu Management rules (owner 2026-12-06)', () => {
  it('every role has its portal: Coaches, Head Coaches and ROF Staff share the coach portal; both administrator roles /admin', () => {
    expect(Object.keys(PORTAL_OF).sort()).toEqual([...APP_ROLES].sort());
    expect(PORTAL_OF).toEqual({
      STUDENT: '/student', TEACHER: '/teacher', MENTOR: '/mentor', HEAD_COACH: '/mentor', ROF_STAFF: '/mentor', ADMIN: '/admin', SUPER_ADMIN: '/admin',
    });
  });

  it('never hidden: each portal home, and Platform settings for the administrator roles only', () => {
    expect(protectedMenus('STUDENT')).toEqual(['/student/dashboard']);
    expect(protectedMenus('TEACHER')).toEqual(['/teacher/dashboard']);
    for (const r of ['MENTOR', 'HEAD_COACH', 'ROF_STAFF'] as const) expect(protectedMenus(r)).toEqual(['/mentor/dashboard']);
    for (const r of ['ADMIN', 'SUPER_ADMIN'] as const) expect(protectedMenus(r)).toEqual(['/admin/dashboard', '/admin/settings']);
  });

  it("accepts menu links of the role's own portal only", () => {
    expect(hiddenListProblems('MENTOR', ['/mentor/marking', '/mentor/marking-overview'])).toEqual({ invalid: [], protected: [] });
    expect(hiddenListProblems('ADMIN', ['/admin/tests', '/admin/marks-reports'])).toEqual({ invalid: [], protected: [] });
    // Another portal, not a link, upper case, a query, a traversal, or too long: refused.
    const bad = ['/admin/users', 'mentor/marking', '/mentor', '/Mentor/marking', '/mentor/marking?x=1', '/mentor/../admin', `/mentor/${'a'.repeat(130)}`];
    expect(hiddenListProblems('MENTOR', bad).invalid).toEqual(bad);
  });

  it('refuses the protected menus', () => {
    expect(hiddenListProblems('ADMIN', ['/admin/settings', '/admin/dashboard', '/admin/tests'])).toEqual({ invalid: [], protected: ['/admin/settings', '/admin/dashboard'] });
    expect(hiddenListProblems('STUDENT', ['/student/dashboard']).protected).toEqual(['/student/dashboard']);
    // Platform settings is an administrators' menu: for another portal it is simply not one of its menus.
    expect(hiddenListProblems('TEACHER', ['/admin/settings']).invalid).toEqual(['/admin/settings']);
  });

  it('stores each link once, sorted; knows the roles', () => {
    expect(normalizeHidden(['/mentor/tests', '/mentor/marking', '/mentor/tests'])).toEqual(['/mentor/marking', '/mentor/tests']);
    expect(isAppRole('ROF_STAFF')).toBe(true);
    expect(isAppRole('ROOT')).toBe(false);
  });
});
