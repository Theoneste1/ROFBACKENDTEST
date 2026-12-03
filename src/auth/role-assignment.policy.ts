/**
 * The role allow-list (Phase 1 plan §4, safety rule 3; P1-05, extended in P1-08).
 *
 * One rule for every path that creates an account or gives it a role — create,
 * invite, CSV import, register/admin, PATCH /admin/users/:id — and for every
 * admin action on an existing account (edit, status, delete, re-send
 * invitation, password-reset link):
 *
 *  - assigning role R needs the global "manage R accounts" permission
 *    (STUDENT → users.manageStudents, MENTOR → users.manageCoaches,
 *    TEACHER → users.manageTeachers, HEAD_COACH → users.manageHeadCoaches,
 *    ADMIN → users.manageAdmins);
 *  - acting on an account needs the same permission for its CURRENT role
 *    ("allowed to manage both the current and the new role");
 *  - SUPER_ADMIN accounts are managed by a SUPER_ADMIN only (to anyone else they do not exist: 404,
 *    Super Administrator privacy, owner 2026-11-28), and the role is
 *    never given on creation — only by a Super Admin's role change (promotion,
 *    with step-up; UsersService) or the operator commands (bootstrap /
 *    break-glass, P1-08);
 *  - the shared seeded account (`admin`, or SEED_ADMIN_USERNAME) never becomes SUPER_ADMIN and
 *    keeps its username (SHARED_ACCOUNT_REFUSED; assertSharedAccountRules — the operator commands
 *    use isSharedAccount too);
 *  - SUPER_ADMIN_BOUNDARY_ENABLED (plan §8.3): when "true" and at least one
 *    active SUPER_ADMIN exists, an ADMIN can no longer manage ADMIN accounts;
 *    with no active SUPER_ADMIN it is not enforced (fail-safe, error logged);
 *  - TEACHER and HEAD_COACH are refused while TEACHERS_ENABLED /
 *    HEAD_COACHES_ENABLED are off (the default);
 *  - any other value, or an actor without the global permission, is refused.
 *
 * Programme-scoped management by Head Coaches (P1-10) never goes through
 * assertCanAssign / assertCanManage (global grants only): membership is
 * ProgrammesService, and coach invitations use assertCanInviteCoach below —
 * the account is created pending an Administrator's approval.
 */
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AuthUser, CallerCtx } from '../common/auth-user.js';
import { isSuperAdmin } from '../common/access/roles.js';
import { isHiddenAccount } from '../common/access/super-admin-privacy.js';
import { AppError } from '../common/errors/app-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PermissionService } from './permission.service.js';
import type { AppRole, Permission } from './permissions.js';
import { isSharedAdminAccount } from './shared-accounts.js';

/**
 * The permission needed to manage accounts of each role. SUPER_ADMIN has no
 * permission entry: only a SUPER_ADMIN actor manages those accounts.
 */
export const MANAGE_PERMISSION: Readonly<Record<AppRole, Permission | null>> = {
  STUDENT:     'users.manageStudents',
  MENTOR:      'users.manageCoaches',
  TEACHER:     'users.manageTeachers',
  HEAD_COACH:  'users.manageHeadCoaches',
  // ROF Staff (owner 2026-12-03): Head Coaches of every programme, managed as Head Coaches are.
  ROF_STAFF:   'users.manageHeadCoaches',
  ADMIN:       'users.manageAdmins',
  SUPER_ADMIN: null,
};

/** Roles behind a feature flag, and the flag's refusal. */
const FLAGGED: Readonly<Partial<Record<AppRole, { env: string; code: string; message: string }>>> = {
  TEACHER:    { env: 'TEACHERS_ENABLED',     code: 'TEACHERS_DISABLED',     message: 'The Teacher role is not enabled yet.' },
  HEAD_COACH: { env: 'HEAD_COACHES_ENABLED', code: 'HEAD_COACHES_DISABLED', message: 'The Head Coach role is not enabled yet.' },
  ROF_STAFF:  { env: 'HEAD_COACHES_ENABLED', code: 'HEAD_COACHES_DISABLED', message: 'The ROF Staff role is not enabled yet.' },
};

/**
 * The running configuration allows this role to be assigned: true for a role without a flag,
 * otherwise only when its flag is exactly "true". The single flag check — assertCanAssign and the
 * GET /api/v1 capabilities both use it, so the two can never disagree.
 */
export function roleFlagOn(role: AppRole, config: { get(key: string): unknown }): boolean {
  const flag = Object.hasOwn(FLAGGED, role) ? FLAGGED[role] : undefined;
  return !flag || config.get(flag.env) === 'true';
}

/** How a role is being given: on a new account, or by changing an existing account's role. */
export type AssignVia = 'create' | 'roleChange';

@Injectable()
export class RoleAssignmentPolicy {
  private readonly logger = new Logger(RoleAssignmentPolicy.name);

  constructor(
    private readonly permissions: PermissionService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  /** The actor may give an account this role. SUPER_ADMIN only by a Super Admin's role change. */
  async assertCanAssign(actor: CallerCtx, role: string, via: AssignVia = 'create'): Promise<void> {
    if (role === 'SUPER_ADMIN' && via === 'create') throw notAssignable(role);
    if (!(await this.mayManage(actor, role))) throw notAssignable(role);
    const flag = Object.hasOwn(FLAGGED, role) ? FLAGGED[role as AppRole] : undefined;
    if (flag && !roleFlagOn(role as AppRole, this.config)) {
      throw new AppError(HttpStatus.FORBIDDEN, flag.code, flag.message, { role });
    }
  }

  /**
   * Invite a Coach into a programme (users.manageCoaches): global (Administrators)
   * or programme scope (Head Coach — the programme itself is checked by the caller,
   * and the account starts pending approval). Nothing else is assignable this way.
   */
  assertCanInviteCoach(actor: CallerCtx): void {
    const scope = this.permissions.scopeOf(actor as AuthUser, 'users.manageCoaches');
    if (scope === 'global' || scope === 'programme') return;
    throw notAssignable('MENTOR');
  }

  /** The seeded shared administrator account: `admin`, or the username in SEED_ADMIN_USERNAME. */
  isSharedAccount(username: string): boolean {
    return isSharedAdminAccount(username, this.config.get<string>('SEED_ADMIN_USERNAME'));
  }

  /**
   * SHARED_ACCOUNT_REFUSED (403): a change to an existing account that would make the shared seeded
   * account a Super Administrator, or give it another username (renaming it would take it out of this
   * rule, so it could then be promoted). `target` is the account as it is now. Every API path that
   * changes an existing account's role or username calls this (UsersService.update); the operator
   * commands check isSharedAccount themselves.
   */
  assertSharedAccountRules(target: { username: string }, change: { role?: string; username?: string }): void {
    if (!this.isSharedAccount(target.username)) return;
    if (change.role === 'SUPER_ADMIN') {
      throw sharedRefused('This is the shared seeded administrator account; it can never become a Super Administrator.');
    }
    if (change.username !== undefined && change.username.trim().toLowerCase() !== target.username.trim().toLowerCase()) {
      throw sharedRefused('The shared seeded administrator account keeps its username.');
    }
  }

  /**
   * The actor may act on an account that currently holds this role. A SUPER_ADMIN account, for anyone but a Super
   * Administrator, does not exist (Super Administrator privacy, owner 2026-11-28): 404, never 403 — a refusal would
   * reveal the account. The services hide it before this check (visibleUsersWhere / isHiddenAccount, with their own
   * not-found error); this is the backstop.
   */
  async assertCanManage(actor: CallerCtx, currentRole: string): Promise<void> {
    if (isHiddenAccount(actor, { role: currentRole })) throw new NotFoundException('User not found.');
    if (!(await this.mayManage(actor, currentRole))) {
      throw new AppError(
        HttpStatus.FORBIDDEN, 'ROLE_NOT_ASSIGNABLE',
        'You cannot manage accounts with this role.', { role: currentRole },
      );
    }
  }

  /** The same rule as assertCanManage, as a boolean (bulk previews count the accounts it would refuse). */
  canManage(actor: CallerCtx, currentRole: string): Promise<boolean> {
    return this.mayManage(actor, currentRole);
  }

  private async mayManage(actor: CallerCtx, role: string): Promise<boolean> {
    if (role === 'SUPER_ADMIN') return isSuperAdmin(actor);
    const permission = Object.hasOwn(MANAGE_PERMISSION, role) ? MANAGE_PERMISSION[role as AppRole] : null;
    if (!permission) return false;
    if (this.permissions.scopeOf(actor as AuthUser, permission) !== 'global') return false;
    if (role === 'ADMIN' && !isSuperAdmin(actor) && (await this.boundaryEnforced())) return false;
    return true;
  }

  /** SUPER_ADMIN_BOUNDARY_ENABLED is on AND an active Super Admin exists (otherwise fail-safe: not enforced). */
  private async boundaryEnforced(): Promise<boolean> {
    if (this.config.get<string>('SUPER_ADMIN_BOUNDARY_ENABLED') !== 'true') return false;
    const active = await this.prisma.user.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
    if (active === 0) {
      this.logger.error('SUPER_ADMIN_BOUNDARY_ENABLED is on but no active Super Admin exists — boundary NOT enforced.');
      return false;
    }
    return true;
  }
}

function sharedRefused(message: string) {
  return new AppError(HttpStatus.FORBIDDEN, 'SHARED_ACCOUNT_REFUSED', message, { role: 'SUPER_ADMIN' });
}

function notAssignable(role: string) {
  return new AppError(HttpStatus.FORBIDDEN, 'ROLE_NOT_ASSIGNABLE', 'This role cannot be assigned.', { role });
}
