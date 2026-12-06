/**
 * Sidebar Menu Management (owner 2026-12-06): which sidebar menus are hidden for each role.
 *
 *  - Everyone signed in reads the menus hidden for their own role (GET /me/sidebar); in "View as", the viewed user's.
 *  - Administrators holding settings.manage read and change the hidden menus of each role (audited) and restore a
 *    role's defaults. Only the Super Administrator sees or changes the Super Administrator's menus.
 *  - No rows = every menu shows, exactly as before this feature. Hiding is navigation only: it changes no permission,
 *    and every page stays protected by the existing authorization.
 */
import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import { APP_ROLES, type AppRole } from '../auth/permissions.js';
import type { CallerCtx } from '../common/auth-user.js';
import { isSuperAdmin } from '../common/access/roles.js';
import { AppError } from '../common/errors/app-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MAX_HIDDEN, PORTAL_OF, hiddenListProblems, isAppRole, normalizeHidden, protectedMenus } from './sidebar-visibility.rules.js';

export interface RoleSidebar {
  role: AppRole;
  portal: string;
  /** The hidden menu links, sorted. */
  hidden: string[];
  /** The menus that can never be hidden. */
  protected: string[];
  /** When this role's menus were last changed; null while it has its defaults. */
  updatedAt: string | null;
}

@Injectable()
export class SidebarVisibilityService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** The menus hidden for the caller's own role (never a protected one, even if an old row says so). */
  async mine(caller: CallerCtx): Promise<{ role: string; hidden: string[] }> {
    // The caller's own role only selects their own rows; an unknown role reads nothing (every menu shows, as before).
    const own = caller.role;
    if (!isAppRole(own)) return { role: own, hidden: [] };
    const locked = new Set(protectedMenus(own));
    const rows = await this.prisma.sidebarMenuVisibility.findMany({ where: { role: own }, select: { menuHref: true } });
    return { role: own, hidden: normalizeHidden(rows.map((r) => r.menuHref).filter((h) => !locked.has(h))) };
  }

  /** Every role the caller may manage, with its hidden menus. The Super Administrator's only for the Super Administrator. */
  async list(caller: CallerCtx): Promise<{ roles: RoleSidebar[]; maxHidden: number }> {
    const roles = APP_ROLES.filter((r) => this.mayManage(caller, r));
    const rows = await this.prisma.sidebarMenuVisibility.findMany({ where: { role: { in: [...roles] } }, select: { role: true, menuHref: true, updatedAt: true } });
    return {
      maxHidden: MAX_HIDDEN,
      roles: roles.map((role) => {
        const mine = rows.filter((r) => r.role === role);
        const latest = mine.reduce<Date | null>((d, r) => (!d || r.updatedAt > d ? r.updatedAt : d), null);
        const locked = new Set(protectedMenus(role));
        return {
          role,
          portal: PORTAL_OF[role],
          hidden: normalizeHidden(mine.map((r) => r.menuHref).filter((h) => !locked.has(h))),
          protected: protectedMenus(role),
          updatedAt: latest ? latest.toISOString() : null,
        };
      }),
    };
  }

  /** Replace a role's hidden menus (audited). An empty list is the same as restoring the defaults. */
  async save(roleParam: string, hiddenIn: string[], caller: CallerCtx): Promise<RoleSidebar> {
    const role = this.managedRole(roleParam, caller);
    const problems = hiddenListProblems(role, hiddenIn);
    if (problems.invalid.length) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SIDEBAR_MENUS', `These are not menus of the ${PORTAL_OF[role]} portal. Reload the page and choose again.`, { invalid: problems.invalid });
    }
    if (problems.protected.length) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'PROTECTED_SIDEBAR_MENUS', 'The home page and Platform settings always stay in the sidebar.', { protected: problems.protected });
    }
    const hidden = normalizeHidden(hiddenIn);
    if (hidden.length > MAX_HIDDEN) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SIDEBAR_MENUS', `At most ${MAX_HIDDEN} menus can be hidden for one role.`);
    }
    await this.prisma.$transaction(async (tx) => {
      const before = normalizeHidden((await tx.sidebarMenuVisibility.findMany({ where: { role }, select: { menuHref: true } })).map((r) => r.menuHref));
      const keep = new Set(hidden);
      const had = new Set(before);
      const removed = before.filter((h) => !keep.has(h));
      const added = hidden.filter((h) => !had.has(h));
      if (!removed.length && !added.length) return;
      if (removed.length) await tx.sidebarMenuVisibility.deleteMany({ where: { role, menuHref: { in: removed } } });
      if (added.length) await tx.sidebarMenuVisibility.createMany({ data: added.map((menuHref) => ({ role, menuHref, updatedById: caller.id })) });
      // The role's "last changed" moves for every save, also when only rows were removed.
      await tx.sidebarMenuVisibility.updateMany({ where: { role }, data: { updatedById: caller.id } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'SIDEBAR_VISIBILITY_SET', entity: 'SidebarMenuVisibility', entityId: role,
        metadata: { role, hidden, added, shownAgain: removed },
      }, tx);
    });
    return this.roleSidebar(role);
  }

  /** A role's sidebar back to its defaults: every menu shows (audited when something was hidden). */
  async reset(roleParam: string, caller: CallerCtx): Promise<RoleSidebar> {
    const role = this.managedRole(roleParam, caller);
    await this.prisma.$transaction(async (tx) => {
      const before = normalizeHidden((await tx.sidebarMenuVisibility.findMany({ where: { role }, select: { menuHref: true } })).map((r) => r.menuHref));
      if (!before.length) return;
      await tx.sidebarMenuVisibility.deleteMany({ where: { role } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'SIDEBAR_VISIBILITY_RESET', entity: 'SidebarMenuVisibility', entityId: role,
        metadata: { role, shownAgain: before },
      }, tx);
    });
    return this.roleSidebar(role);
  }

  private async roleSidebar(role: AppRole): Promise<RoleSidebar> {
    const rows = await this.prisma.sidebarMenuVisibility.findMany({ where: { role }, select: { menuHref: true, updatedAt: true } });
    const latest = rows.reduce<Date | null>((d, r) => (!d || r.updatedAt > d ? r.updatedAt : d), null);
    return { role, portal: PORTAL_OF[role], hidden: normalizeHidden(rows.map((r) => r.menuHref)), protected: protectedMenus(role), updatedAt: latest ? latest.toISOString() : null };
  }

  /** Only the Super Administrator manages the Super Administrator's sidebar (owner 2026-12-06). */
  private mayManage(caller: CallerCtx, role: AppRole): boolean {
    return !isSuperAdmin({ role }) || isSuperAdmin(caller);
  }

  private managedRole(roleParam: string, caller: CallerCtx): AppRole {
    if (!isAppRole(roleParam)) throw new AppError(HttpStatus.NOT_FOUND, 'UNKNOWN_ROLE', 'There is no such role.');
    if (!this.mayManage(caller, roleParam)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'SUPER_ADMIN_ONLY', "Only the Super Administrator can change the Super Administrator's sidebar.");
    }
    return roleParam;
  }
}
