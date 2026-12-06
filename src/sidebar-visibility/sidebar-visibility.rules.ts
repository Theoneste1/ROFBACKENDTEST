/**
 * Sidebar Menu Management (owner 2026-12-06): the rules, with no database access (unit-tested in
 * sidebar-visibility.rules.spec.ts).
 *
 *  - A menu is named by its link in the role's portal ("/mentor/marking"), so the backend keeps no copy of the menus:
 *    the frontend owns them, and a new menu can be hidden as soon as it exists.
 *  - Each role has one portal: Students /student, Teachers /teacher, Coaches, Head Coaches and ROF Staff /mentor,
 *    Administrators and the Super Administrator /admin.
 *  - Never hidden (owner): each portal's home, and Platform settings for the roles that have it (/admin), so an
 *    administrator cannot lock themselves out of this page.
 *  - Navigation only: hiding a menu changes no permission and no page access.
 */
import { APP_ROLES, type AppRole } from '../auth/permissions.js';

export const PORTAL_OF: Readonly<Record<AppRole, string>> = {
  STUDENT: '/student',
  TEACHER: '/teacher',
  MENTOR: '/mentor',
  HEAD_COACH: '/mentor',
  ROF_STAFF: '/mentor',
  ADMIN: '/admin',
  SUPER_ADMIN: '/admin',
};

/** The menus of a role that can never be hidden: the portal's home, and Platform settings in the administrators' portal. */
export function protectedMenus(role: AppRole): string[] {
  const portal = PORTAL_OF[role];
  return portal === '/admin' ? [`${portal}/dashboard`, '/admin/settings'] : [`${portal}/dashboard`];
}

export const MAX_HIDDEN = 100;
const HREF = /^\/(admin|mentor|teacher|student)(\/[a-z0-9][a-z0-9-]*)+$/;
const MAX_HREF = 120;

export const isAppRole = (role: string): role is AppRole => (APP_ROLES as readonly string[]).includes(role);

export interface HiddenListProblems {
  /** Not a menu link of this role's portal. */
  invalid: string[];
  /** A menu that can never be hidden. */
  protected: string[];
}

/** The problems of a hidden list for `role`; both lists empty when it can be saved. */
export function hiddenListProblems(role: AppRole, hidden: readonly string[]): HiddenListProblems {
  const portal = PORTAL_OF[role];
  const locked = new Set(protectedMenus(role));
  const invalid: string[] = [];
  const blocked: string[] = [];
  for (const href of hidden) {
    if (typeof href !== 'string' || href.length > MAX_HREF || !HREF.test(href) || !href.startsWith(`${portal}/`)) invalid.push(String(href));
    else if (locked.has(href)) blocked.push(href);
  }
  return { invalid, protected: blocked };
}

/** The list as stored: each link once, in a stable order. */
export const normalizeHidden = (hidden: readonly string[]): string[] => [...new Set(hidden)].sort();
