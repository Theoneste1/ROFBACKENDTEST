/**
 * Communication Groups (owner 2026-12-13): groups, their settings and picture, their members and where members come
 * from (LMS users, a camp's invitations, a competition's registered schools), the member directory and the members'
 * pictures inside the group. The discussions and the e-mails have their own services; every one of them decides access
 * through `access()` here (communication-groups.rules.ts), on every request.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import { PermissionService } from '../auth/permission.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { isHiddenAccount, visibleUsersWhere } from '../common/access/super-admin-privacy.js';
import { AppError } from '../common/errors/app-error.js';
import { paginated } from '../common/pagination.js';
import { StorageService } from '../common/storage/storage.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, MAX_ADD_AT_ONCE, cleanText, displayNameFor, groupAccess, groupLink, mayGiveRole, preview,
  type GroupAccess, type GroupRole, type PostingPolicy,
} from './communication-groups.rules.js';
import { NOT_ARCHIVED } from '../users/not-archived.js';

export const MANAGE_PERMISSION = 'communicationGroups.manage';
const NO_STORE = 'private, no-store';

export interface GroupCtx {
  group: { id: string; name: string; archivedAt: Date | null; postingPolicy: PostingPolicy; adminsCanEmail: boolean; version: number };
  role: GroupRole | null;
  manager: boolean;
  access: GroupAccess;
}

const PERSON = { id: true, username: true, firstName: true, lastName: true, role: true, avatarFileId: true } as const;
type Person = { id: string; username: string; firstName: string; lastName: string; role: string; avatarFileId: string | null };

export interface CreateGroupInput {
  name: string; description?: string | null; postingPolicy?: PostingPolicy; adminsCanEmail?: boolean;
  memberIds?: string[]; adminIds?: string[]; joinAsAdmin?: boolean;
}
export interface UpdateGroupInput { name?: string; description?: string | null; postingPolicy?: PostingPolicy; adminsCanEmail?: boolean; expectedVersion?: number }
export interface ListGroupsQuery { scope?: 'mine' | 'managed' | 'all'; search?: string; archived?: boolean; page?: number; limit?: number }
export interface MembersQuery { search?: string; role?: GroupRole; page?: number; limit?: number }
export interface CandidatesQuery { search?: string; role?: string; schoolId?: string; page?: number; limit?: number }
export interface ImportInput { source: 'CAMP' | 'COMPETITION'; campId?: string; response?: 'ATTENDING' | 'PENDING' | 'DECLINED'; editionId?: string }

@Injectable()
export class CommunicationGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  isManager(user: AuthUser): boolean {
    return this.permissions.has(user, MANAGE_PERMISSION as never);
  }

  /** The caller's access to a group; a group the caller may not see is a 404 (never revealed by its id). */
  async access(groupId: string, user: AuthUser): Promise<GroupCtx> {
    const group = await this.prisma.communicationGroup.findUnique({
      where: { id: groupId },
      select: { id: true, name: true, archivedAt: true, postingPolicy: true, adminsCanEmail: true, version: true, members: { where: { userId: user.id }, select: { role: true } } },
    });
    const manager = this.isManager(user);
    const role = (group?.members[0]?.role ?? null) as GroupRole | null;
    if (!group || (!manager && !role)) throw new NotFoundException('Group not found.');
    const access = groupAccess({ manager, role, archived: !!group.archivedAt, postingPolicy: group.postingPolicy, adminsCanEmail: group.adminsCanEmail });
    const { members: _m, ...g } = group;
    return { group: g, role, manager, access };
  }

  /** Refuse with a plain reason when the access is missing (an archived group says so). */
  require(ctx: GroupCtx, ok: boolean, what: string) {
    if (ok) return;
    if (ctx.group.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'GROUP_ARCHIVED', 'This group is archived: it can be read but not changed. An administrator can restore it.');
    throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', `Only the group's administrators can ${what}.`);
  }

  /**
   * Adding people (searching every LMS account, a camp's or a competition's people): managers only (review
   * 2026-12-13). A group administrator who is not an LMS administrator never gets the LMS user directory.
   */
  requireAdd(ctx: GroupCtx) {
    if (ctx.access.add) return;
    if (ctx.group.archivedAt) this.require(ctx, false, 'add members');
    throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only LMS administrators can add people to a group. Ask one to add them.');
  }

  /** How a person appears to the caller inside a group: picture (through the group), username, display name, role. */
  person(viewer: AuthUser, groupId: string, p: Person | null) {
    if (!p) return { id: null, username: null, displayName: 'Former member', role: null, avatarUrl: null };
    const hidden = isHiddenAccount(viewer, p);
    return {
      id: p.id, username: p.username, displayName: displayNameFor(viewer, p), role: p.role,
      avatarUrl: p.avatarFileId && !hidden ? `/api/v1/communication-groups/${groupId}/members/${p.id}/avatar?v=${p.avatarFileId}` : null,
    };
  }

  // ── Groups ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Create a group (communicationGroups.manage): the creator becomes its administrator unless told otherwise. */
  async create(input: CreateGroupInput, user: AuthUser) {
    const name = cleanText(input.name, GROUP_NAME_MAX);
    if (name.length < 2) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_GROUP', 'Give the group a name of at least 2 characters.');
    const adminIds = [...new Set(input.adminIds ?? [])];
    const memberIds = [...new Set([...(input.memberIds ?? []), ...adminIds])];
    if (memberIds.length > MAX_ADD_AT_ONCE) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY_MEMBERS', `Add at most ${MAX_ADD_AT_ONCE} people at once.`);
    const people = await this.eligible(memberIds, user);
    if (input.joinAsAdmin === false && !adminIds.some((id) => people.has(id))) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'GROUP_NEEDS_ADMIN', 'Choose at least one administrator for the group.');
    }
    const joinAsAdmin = input.joinAsAdmin ?? true;
    const group = await this.prisma.$transaction(async (tx) => {
      const g = await tx.communicationGroup.create({
        data: {
          name, description: cleanText(input.description, GROUP_DESCRIPTION_MAX) || null, postingPolicy: input.postingPolicy ?? 'ALL_MEMBERS',
          adminsCanEmail: input.adminsCanEmail ?? true, createdById: user.id,
        },
      });
      const rows = [...people].filter((id) => id !== user.id || !joinAsAdmin)
        .map((userId) => ({ groupId: g.id, userId, role: (adminIds.includes(userId) ? 'ADMIN' : 'MEMBER') as GroupRole, source: 'MANUAL', addedById: user.id }));
      if (joinAsAdmin) rows.push({ groupId: g.id, userId: user.id, role: 'ADMIN', source: 'CREATOR', addedById: user.id });
      if (rows.length) await tx.communicationGroupMember.createMany({ data: rows, skipDuplicates: true });
      await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_CREATED', entity: 'CommunicationGroup', entityId: g.id, metadata: { members: rows.length, admins: rows.filter((r) => r.role === 'ADMIN').length } }, tx);
      return g;
    });
    await this.notifyAdded(group.id, group.name, [...people].filter((id) => id !== user.id));
    return this.overview(group.id, user);
  }

  /** The groups: mine (member), managed (group administrator or moderator), all (communicationGroups.manage). */
  async list(q: ListGroupsQuery, user: AuthUser) {
    const scope = q.scope ?? 'mine';
    const manager = this.isManager(user);
    if (scope === 'all' && !manager) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only administrators can see every group.');
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 20));
    const search = q.search?.trim();
    const where: Prisma.CommunicationGroupWhereInput = {
      archivedAt: q.archived ? { not: null } : null,
      ...(search && { OR: [{ name: { contains: search, mode: 'insensitive' } }, { description: { contains: search, mode: 'insensitive' } }] }),
      ...(scope === 'mine' && { members: { some: { userId: user.id } } }),
      ...(scope === 'managed' && { members: { some: { userId: user.id, role: { in: ['ADMIN', 'MODERATOR'] } } } }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.communicationGroup.count({ where }),
      this.prisma.communicationGroup.findMany({
        where, skip: (page - 1) * limit, take: limit, orderBy: [{ lastActivityAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        select: {
          id: true, name: true, description: true, pictureFileId: true, archivedAt: true, lastActivityAt: true, createdAt: true,
          _count: { select: { members: { where: { user: NOT_ARCHIVED } } } }, members: { where: { userId: user.id }, select: { role: true } },
        },
      }),
    ]);
    return paginated(rows.map((g) => ({
      id: g.id, name: g.name, description: g.description, memberCount: g._count.members, myRole: g.members[0]?.role ?? null,
      pictureUrl: g.pictureFileId ? `/api/v1/communication-groups/${g.id}/picture?v=${g.pictureFileId}` : null,
      archived: !!g.archivedAt, lastActivityAt: g.lastActivityAt, createdAt: g.createdAt,
    })), total, page, limit);
  }

  /** A group's page: name, description, picture, counts, administrators, recent activity, what the caller may do. */
  async overview(groupId: string, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    const g = await this.prisma.communicationGroup.findUniqueOrThrow({
      where: { id: groupId },
      select: {
        id: true, name: true, description: true, pictureFileId: true, postingPolicy: true, adminsCanEmail: true, version: true,
        archivedAt: true, lastActivityAt: true, createdAt: true, createdBy: { select: PERSON },
        _count: { select: { members: { where: { user: NOT_ARCHIVED } } } },
      },
    });
    const [admins, recent, openReports] = await Promise.all([
      this.prisma.communicationGroupMember.findMany({
        where: { groupId, role: { in: ['ADMIN', 'MODERATOR'] }, user: NOT_ARCHIVED }, take: 20, orderBy: [{ role: 'asc' }, { addedAt: 'asc' }],
        select: { role: true, user: { select: PERSON } },
      }),
      this.prisma.communicationGroupMessage.findMany({
        where: { groupId, deletedAt: null, hiddenAt: null }, orderBy: { createdAt: 'desc' }, take: 5,
        select: { id: true, parentId: true, body: true, isAnnouncement: true, createdAt: true, author: { select: PERSON } },
      }),
      ctx.access.moderate ? this.prisma.communicationGroupReport.count({ where: { groupId, status: 'OPEN' } }) : Promise.resolve(0),
    ]);
    return {
      id: g.id, name: g.name, description: g.description,
      pictureUrl: g.pictureFileId ? `/api/v1/communication-groups/${g.id}/picture?v=${g.pictureFileId}` : null,
      postingPolicy: g.postingPolicy, adminsCanEmail: g.adminsCanEmail, version: g.version, archived: !!g.archivedAt,
      lastActivityAt: g.lastActivityAt, createdAt: g.createdAt, createdBy: this.person(user, g.id, g.createdBy),
      memberCount: g._count.members, myRole: ctx.role, isManager: ctx.manager, openReports,
      administrators: admins.map((a) => ({ ...this.person(user, g.id, a.user), groupRole: a.role })),
      recentActivity: recent.map((m) => ({ id: m.id, isReply: !!m.parentId, isAnnouncement: m.isAnnouncement, preview: preview(m.body), createdAt: m.createdAt, author: this.person(user, g.id, m.author) })),
      can: ctx.access,
    };
  }

  /** Change the name, description or discussion settings (the group's administrators; the e-mail switch: a manager). */
  async update(groupId: string, input: UpdateGroupInput, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    this.require(ctx, ctx.access.manage, 'change the group');
    if (input.adminsCanEmail !== undefined && input.adminsCanEmail !== ctx.group.adminsCanEmail && !ctx.manager) {
      throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only an LMS administrator can decide whether the group\'s administrators may e-mail it.');
    }
    const data: Prisma.CommunicationGroupUpdateInput = {};
    if (input.name !== undefined) {
      const name = cleanText(input.name, GROUP_NAME_MAX);
      if (name.length < 2) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_GROUP', 'Give the group a name of at least 2 characters.');
      data.name = name;
    }
    if (input.description !== undefined) data.description = cleanText(input.description, GROUP_DESCRIPTION_MAX) || null;
    if (input.postingPolicy !== undefined) data.postingPolicy = input.postingPolicy;
    if (input.adminsCanEmail !== undefined) data.adminsCanEmail = input.adminsCanEmail;
    const fields = Object.keys(data);
    if (!fields.length) return this.overview(groupId, user);
    const { count } = await this.prisma.communicationGroup.updateMany({
      where: { id: groupId, ...(input.expectedVersion !== undefined && { version: input.expectedVersion }) },
      data: { ...(data as Prisma.CommunicationGroupUpdateManyMutationInput), version: { increment: 1 } },
    });
    if (!count) throw new AppError(HttpStatus.CONFLICT, 'GROUP_CHANGED', 'Someone else changed this group in the meantime. Show the latest version, then make your change again.');
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_UPDATED', entity: 'CommunicationGroup', entityId: groupId, metadata: { fields } });
    return this.overview(groupId, user);
  }

  /** Archive (read-only) or restore a group: communicationGroups.manage. */
  async setArchived(groupId: string, archived: boolean, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    if (!ctx.access.archive) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only an LMS administrator can archive or restore a group.');
    if (!!ctx.group.archivedAt === archived) return this.overview(groupId, user);
    await this.prisma.communicationGroup.update({ where: { id: groupId }, data: archived ? { archivedAt: new Date(), archivedById: user.id, version: { increment: 1 } } : { archivedAt: null, archivedById: null, version: { increment: 1 } } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: archived ? 'COMMUNICATION_GROUP_ARCHIVED' : 'COMMUNICATION_GROUP_RESTORED', entity: 'CommunicationGroup', entityId: groupId });
    return this.overview(groupId, user);
  }

  // ── Picture ────────────────────────────────────────────────────────────────────────────────────────────────────

  async setPicture(groupId: string, file: Express.Multer.File | undefined, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    this.require(ctx, ctx.access.manage, 'change the picture');
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'FILE_REQUIRED', 'Choose a picture (JPEG, PNG or WebP, at most 2 MB).');
    const stored = await this.storage.store(file, 'GROUP_PICTURE', user.id);
    await this.prisma.communicationGroup.update({ where: { id: groupId }, data: { pictureFileId: stored.id } });   // the old one: the nightly clean-up
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_UPDATED', entity: 'CommunicationGroup', entityId: groupId, metadata: { fields: ['picture'] } });
    return this.overview(groupId, user);
  }

  async removePicture(groupId: string, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    this.require(ctx, ctx.access.manage, 'change the picture');
    await this.prisma.communicationGroup.update({ where: { id: groupId }, data: { pictureFileId: null } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_UPDATED', entity: 'CommunicationGroup', entityId: groupId, metadata: { fields: ['picture'] } });
    return this.overview(groupId, user);
  }

  async sendPicture(groupId: string, user: AuthUser, res: Response) {
    await this.access(groupId, user);
    const g = await this.prisma.communicationGroup.findUnique({ where: { id: groupId }, select: { pictureFile: { select: { storageKey: true, mimeType: true, originalName: true, size: true } } } });
    if (!g?.pictureFile) throw new NotFoundException('This group has no picture.');
    await this.storage.send(res, g.pictureFile, { cacheControl: NO_STORE });
  }

  // ── Members ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The member directory (members and managers): picture, username, display name, LMS role, group role. */
  async members(groupId: string, q: MembersQuery, user: AuthUser) {
    await this.access(groupId, user);
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 30));
    const search = q.search?.trim();
    const where: Prisma.CommunicationGroupMemberWhereInput = {
      groupId, ...(q.role && { role: q.role }),
      // Owner 2026-12-23: an archived account is not listed (src/users/not-archived.ts).
      user: { ...NOT_ARCHIVED, ...(search && { OR: [{ username: { contains: search, mode: 'insensitive' } }, { firstName: { contains: search, mode: 'insensitive' } }, { lastName: { contains: search, mode: 'insensitive' } }] }) },
    };
    const [total, rows] = await Promise.all([
      this.prisma.communicationGroupMember.count({ where }),
      this.prisma.communicationGroupMember.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: [{ role: 'desc' }, { user: { firstName: 'asc' } }, { user: { lastName: 'asc' } }],
        select: { role: true, addedAt: true, source: true, user: { select: PERSON } },
      }),
    ]);
    return paginated(rows.map((m) => ({ ...this.person(user, groupId, m.user), groupRole: m.role, addedAt: m.addedAt, source: m.source })), total, page, limit);
  }

  /** A member's picture, for the other members of the same group (the group decides, not the profile rules). */
  async sendMemberAvatar(groupId: string, memberId: string, viewer: AuthUser, res: Response) {
    await this.access(groupId, viewer);
    const m = await this.prisma.communicationGroupMember.findUnique({
      where: { groupId_userId: { groupId, userId: memberId } },
      select: { user: { select: { role: true, avatarFile: { select: { storageKey: true, mimeType: true, originalName: true, size: true } } } } },
    });
    if (!m || !m.user.avatarFile || isHiddenAccount(viewer, m.user)) throw new NotFoundException('No picture.');
    await this.storage.send(res, m.user.avatarFile, { cacheControl: NO_STORE });
  }

  /** People to add (managers): active LMS users by name, username, role or school. */
  async candidates(groupId: string, q: CandidatesQuery, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    this.requireAdd(ctx);
    return this.searchPeople(q, user, groupId);
  }

  /** The same search before a group exists (creating one: communicationGroups.manage). */
  async searchPeople(q: CandidatesQuery, user: AuthUser, groupId?: string) {
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(50, Math.max(1, q.limit ?? 20));
    const search = q.search?.trim();
    const where: Prisma.UserWhereInput = {
      AND: [
        visibleUsersWhere(user), { accountStatus: 'ACTIVE' },
        ...(q.role ? [{ role: q.role as never }] : []),
        ...(q.schoolId ? [{ OR: [{ schoolId: q.schoolId }, { teacherSchools: { some: { schoolId: q.schoolId, isActive: true } } }] }] : []),
        ...(search ? [{ OR: [{ username: { contains: search, mode: 'insensitive' as const } }, { firstName: { contains: search, mode: 'insensitive' as const } }, { lastName: { contains: search, mode: 'insensitive' as const } }] }] : []),
      ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where, skip: (page - 1) * limit, take: limit, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
        select: {
          ...PERSON, school: { select: { name: true } },
          ...(groupId && { communicationGroupMemberships: { where: { groupId }, select: { role: true } } }),
        },
      }),
    ]);
    return paginated(rows.map((r) => ({
      id: r.id, username: r.username, name: `${r.firstName} ${r.lastName}`.replace(/\s+/g, ' ').trim(), role: r.role, schoolName: r.school?.name ?? null,
      groupRole: (r as { communicationGroupMemberships?: { role: string }[] }).communicationGroupMemberships?.[0]?.role ?? null,
    })), total, page, limit);
  }

  /** Add LMS users (managers; never twice; their LMS role, school and permissions are untouched). */
  async addMembers(groupId: string, input: { userIds: string[]; role?: GroupRole }, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    const role = input.role ?? 'MEMBER';
    this.requireAdd(ctx);
    this.require(ctx, mayGiveRole(ctx.access, role), role === 'ADMIN' ? 'add administrators' : 'add members');
    const ids = [...new Set(input.userIds)];
    if (!ids.length || ids.length > MAX_ADD_AT_ONCE) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SELECTION', `Choose between 1 and ${MAX_ADD_AT_ONCE} people.`);
    const people = await this.eligible(ids, user);
    return this.insertMembers(ctx, [...people], role, 'MANUAL', user, ids.length - people.size);
  }

  /** The sources a group can take members from: camps (their invited students) and competition editions. */
  async sources(user: AuthUser) {
    if (!this.isManager(user)) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only administrators can add members from camps and competitions.');
    const [camps, editions] = await Promise.all([
      this.prisma.camp.findMany({ orderBy: [{ year: 'desc' }, { campName: 'asc' }], select: { id: true, year: true, campName: true, discipline: { select: { name: true } }, _count: { select: { invitations: { where: { status: 'PUBLISHED' } } } } } }),
      this.prisma.competitionEdition.findMany({ orderBy: { year: 'desc' }, select: { id: true, year: true, name: true, _count: { select: { registrations: true } } } }),
    ]);
    return {
      camps: camps.map((c) => ({ id: c.id, year: c.year, name: c.campName, subject: c.discipline?.name ?? null, invitations: c._count.invitations })),
      competitions: editions.map((e) => ({ id: e.id, year: e.year, name: e.name, registrations: e._count.registrations })),
    };
  }

  /**
   * Add members from existing records (communicationGroups.manage): a camp's invited students — only invitations
   * already sent (PUBLISHED): a student selected but not yet told is never added, nor notified (review 2026-12-13) —
   * optionally by answer, or
   * a competition edition's registered schools — their coordinator accounts and the schools' coordinating teachers.
   * Contacts typed in a registration without an LMS account cannot join a group (they cannot sign in).
   */
  async importMembers(groupId: string, input: ImportInput, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    this.requireAdd(ctx);
    let ids: string[] = [];
    if (input.source === 'CAMP') {
      if (!input.campId) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SOURCE', 'Choose the camp.');
      const rows = await this.prisma.campInvitation.findMany({ where: { campId: input.campId, status: 'PUBLISHED', ...(input.response && { response: input.response }) }, select: { studentId: true } });
      ids = rows.map((r) => r.studentId);
    } else {
      if (!input.editionId) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_SOURCE', 'Choose the competition.');
      const regs = await this.prisma.competitionRegistration.findMany({ where: { editionId: input.editionId, status: { notIn: ['REJECTED', 'WITHDRAWN'] } }, select: { coordinatorUserId: true, schoolId: true } });
      const schoolIds = [...new Set(regs.map((r) => r.schoolId).filter((x): x is string => !!x))];
      const teachers = schoolIds.length ? await this.prisma.teacherSchoolAssignment.findMany({ where: { schoolId: { in: schoolIds }, role: 'PRIMARY', isActive: true }, select: { teacherId: true } }) : [];
      ids = [...regs.map((r) => r.coordinatorUserId).filter((x): x is string => !!x), ...teachers.map((t) => t.teacherId)];
    }
    const unique = [...new Set(ids)];
    const people = await this.eligible(unique, user);
    return this.insertMembers(ctx, [...people], 'MEMBER', input.source, user, unique.length - people.size);
  }

  /** Change a member's role in the group. */
  async setRole(groupId: string, memberId: string, role: GroupRole, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    const m = await this.prisma.communicationGroupMember.findUnique({ where: { groupId_userId: { groupId, userId: memberId } }, select: { role: true } });
    if (!m) throw new NotFoundException('This person is not a member of the group.');
    // Giving or taking away the ADMIN role needs the right to assign administrators.
    this.require(ctx, mayGiveRole(ctx.access, role) && mayGiveRole(ctx.access, m.role as GroupRole), 'change administrators');
    if (m.role === role) return { userId: memberId, groupRole: role };
    await this.prisma.communicationGroupMember.update({ where: { groupId_userId: { groupId, userId: memberId } }, data: { role } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_MEMBER_ROLE_CHANGED', entity: 'CommunicationGroup', entityId: groupId, metadata: { userId: memberId, from: m.role, to: role } });
    return { userId: memberId, groupRole: role };
  }

  /** Remove a member: their access to the group, its discussions and its members ends at once. */
  async removeMember(groupId: string, memberId: string, user: AuthUser) {
    const ctx = await this.access(groupId, user);
    const m = await this.prisma.communicationGroupMember.findUnique({ where: { groupId_userId: { groupId, userId: memberId } }, select: { role: true } });
    if (!m) throw new NotFoundException('This person is not a member of the group.');
    // Anyone may leave a group; removing someone else needs the group's administration (an administrator: assignAdmins).
    if (memberId !== user.id) this.require(ctx, mayGiveRole(ctx.access, m.role as GroupRole), 'remove members');
    await this.prisma.communicationGroupMember.delete({ where: { groupId_userId: { groupId, userId: memberId } } });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_MEMBER_REMOVED', entity: 'CommunicationGroup', entityId: groupId, metadata: { userId: memberId, role: m.role, self: memberId === user.id } });
    return { removed: true };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The ids of active accounts the caller may see (a Super Administrator stays hidden from others). */
  private async eligible(ids: string[], viewer: AuthUser): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.prisma.user.findMany({ where: { AND: [{ id: { in: ids } }, { accountStatus: 'ACTIVE' }, visibleUsersWhere(viewer)] }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  private async insertMembers(ctx: GroupCtx, ids: string[], role: GroupRole, source: string, user: AuthUser, notEligible: number) {
    const existing = new Set((await this.prisma.communicationGroupMember.findMany({ where: { groupId: ctx.group.id, userId: { in: ids } }, select: { userId: true } })).map((r) => r.userId));
    const fresh = ids.filter((id) => !existing.has(id));
    let added = 0;
    for (let i = 0; i < fresh.length; i += 500) {
      const { count } = await this.prisma.communicationGroupMember.createMany({
        data: fresh.slice(i, i + 500).map((userId) => ({ groupId: ctx.group.id, userId, role, source, addedById: user.id })), skipDuplicates: true,
      });
      added += count;
    }
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_MEMBERS_ADDED', entity: 'CommunicationGroup', entityId: ctx.group.id, metadata: { added, alreadyMembers: existing.size, notEligible, role, source } });
    await this.notifyAdded(ctx.group.id, ctx.group.name, fresh.filter((id) => id !== user.id));
    return { added, alreadyMembers: existing.size, notEligible };
  }

  /** "You were added to <group>" (in-app). */
  private async notifyAdded(groupId: string, name: string, userIds: string[]) {
    if (!userIds.length) return;
    await this.notifications.notify(userIds, {
      category: 'DISCUSSIONS', type: 'communicationGroup.memberAdded', title: `You were added to ${name}`,
      body: `You are now a member of the group "${name}". Open it to see its members and discussions.`, link: groupLink(groupId), data: { groupId },
    }, { email: false });
  }
}
