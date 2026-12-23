/**
 * Communication Groups (owner 2026-12-13): a group's discussion space — topics, one level of replies, announcements,
 * pinned messages, files, search, reports and moderation — and its notifications. Every request is decided by
 * CommunicationGroupsService.access(): a non-member (and not a manager) gets a 404, a removed member at once.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { paginated } from '../common/pagination.js';
import { StorageService } from '../common/storage/storage.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CommunicationGroupsService, type GroupCtx } from './communication-groups.service.js';
import {
  MAX_MESSAGE_ATTACHMENTS, MESSAGE_MAX, REACTION_TYPES, REPORT_REASON_MAX, cleanPoll, cleanText, groupLink, mentionsIn,
  pinNotificationKey, pollOpen, postsNotificationKey, preview, type ReactionType,
} from './communication-groups.rules.js';
import { NOT_ARCHIVED } from '../users/not-archived.js';

const PERSON = { id: true, username: true, firstName: true, lastName: true, role: true, avatarFileId: true } as const;
const MESSAGE = {
  id: true, groupId: true, parentId: true, body: true, isAnnouncement: true, pinnedAt: true, editedAt: true, deletedAt: true, hiddenAt: true,
  replyCount: true, createdAt: true, authorId: true, author: { select: PERSON }, isQuestion: true, mentionsAll: true,
  attachments: { orderBy: { sortOrder: 'asc' as const }, select: { id: true, file: { select: { id: true, originalName: true, mimeType: true, size: true } } } },
  // Group chat (owner 2026-12-19): reactions, @tags and a choice question. A group has at most a few thousand members,
  // so a message's reactions and answers are read whole and counted here.
  reactions: { select: { type: true, userId: true } },
  mentions: { select: { user: { select: { id: true, username: true } } } },
  poll: {
    select: {
      id: true, question: true, allowMultiple: true, closesAt: true, closedAt: true,
      options: { orderBy: { sortOrder: 'asc' as const }, select: { id: true, label: true } },
      votes: { select: { userId: true, optionId: true } },
    },
  },
} as const;
type MessageRow = Prisma.CommunicationGroupMessageGetPayload<{ select: typeof MESSAGE }>;

export interface MessagesQuery { view?: 'all' | 'announcements' | 'pinned' | 'questions'; search?: string; page?: number; limit?: number }
export interface PollInput { question: string; options: string[]; allowMultiple?: boolean; closesAt?: string | null }
export interface PostInput { body: string; parentId?: string; isAnnouncement?: boolean; isQuestion?: boolean; attachmentIds?: string[]; poll?: PollInput }
export interface PollEditInput { question?: string; options?: string[]; allowMultiple?: boolean; closesAt?: string | null }

@Injectable()
export class GroupDiscussionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groups: CommunicationGroupsService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  /** What a reader sees of a message: a deleted one says so, a hidden one only to moderators. */
  private present(m: MessageRow, ctx: GroupCtx, viewer: AuthUser) {
    const mine = !!m.authorId && m.authorId === viewer.id;
    const removed = !!m.deletedAt || (!!m.hiddenAt && !ctx.access.moderate);
    const open = !m.deletedAt && !m.hiddenAt && !ctx.group.archivedAt;
    return {
      id: m.id, parentId: m.parentId, isAnnouncement: m.isAnnouncement, isQuestion: m.isQuestion, pinned: !!m.pinnedAt, pinnedAt: m.pinnedAt,
      body: removed ? null : m.body, deleted: !!m.deletedAt, hidden: !!m.hiddenAt, editedAt: m.editedAt, createdAt: m.createdAt,
      replyCount: m.replyCount, author: this.groups.person(viewer, m.groupId, m.author),
      attachments: removed ? [] : m.attachments.map((a) => ({ id: a.id, name: a.file.originalName, mimeType: a.file.mimeType, size: a.file.size })),
      mentionsAll: !removed && m.mentionsAll,
      mentions: removed ? [] : m.mentions.map((x) => ({ id: x.user.id, username: x.user.username })),
      reactions: removed ? [] : this.reactionSummary(m.reactions, viewer.id),
      poll: removed || !m.poll ? null : this.presentPoll(m.poll, m, ctx, viewer),
      mine,
      can: {
        react: open && ctx.access.reply,
        edit: mine && !m.deletedAt && !m.hiddenAt && !ctx.group.archivedAt,
        delete: !m.deletedAt && !ctx.group.archivedAt && (mine || ctx.access.moderate),
        pin: !m.parentId && !m.deletedAt && ctx.access.moderate,
        hide: !m.deletedAt && ctx.access.moderate,
        report: !mine && !m.deletedAt && !m.hiddenAt && !ctx.group.archivedAt && ctx.role !== null,
      },
    };
  }

  /** Topics (newest activity first, pinned on top), announcements only, pinned only, or a search of every message. */
  async list(groupId: string, q: MessagesQuery, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(50, Math.max(1, q.limit ?? 20));
    const search = q.search?.trim();
    const visible: Prisma.CommunicationGroupMessageWhereInput = ctx.access.moderate ? {} : { hiddenAt: null };
    const where: Prisma.CommunicationGroupMessageWhereInput = search
      ? { groupId, deletedAt: null, hiddenAt: null, body: { contains: search, mode: 'insensitive' } }
      : {
        groupId, parentId: null, ...visible,
        ...(q.view === 'announcements' && { isAnnouncement: true }),
        ...(q.view === 'pinned' && { pinnedAt: { not: null } }),
        ...(q.view === 'questions' && { isQuestion: true }),
      };
    const orderBy: Prisma.CommunicationGroupMessageOrderByWithRelationInput[] = search
      ? [{ createdAt: 'desc' }]
      : [{ pinnedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }];
    const [total, rows] = await Promise.all([
      this.prisma.communicationGroupMessage.count({ where }),
      this.prisma.communicationGroupMessage.findMany({ where, orderBy, skip: (page - 1) * limit, take: limit, select: MESSAGE }),
    ]);
    return paginated(rows.map((m) => this.present(m, ctx, user)), total, page, limit);
  }

  /** The replies of a topic, oldest first. */
  async replies(groupId: string, messageId: string, q: { page?: number; limit?: number }, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    await this.topic(groupId, messageId);
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 50));
    const where: Prisma.CommunicationGroupMessageWhereInput = { groupId, parentId: messageId, ...(ctx.access.moderate ? {} : { hiddenAt: null }) };
    const [total, rows] = await Promise.all([
      this.prisma.communicationGroupMessage.count({ where }),
      this.prisma.communicationGroupMessage.findMany({ where, orderBy: { createdAt: 'asc' }, skip: (page - 1) * limit, take: limit, select: MESSAGE }),
    ]);
    return paginated(rows.map((m) => this.present(m, ctx, user)), total, page, limit);
  }

  /** Upload a file to share in a message (a member who may write): attached when the message is posted. */
  async upload(groupId: string, file: Express.Multer.File | undefined, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.reply, 'share files');
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'FILE_REQUIRED', 'Choose a file (PDF, Word, PowerPoint or a picture, at most 10 MB).');
    const stored = await this.storage.store(file, 'GROUP_ATTACHMENT', user.id);
    return { id: stored.id, name: stored.originalName, mimeType: stored.mimeType, size: stored.size };
  }

  /** Post a topic, a reply or (the group's administrators) an announcement. */
  async post(groupId: string, input: PostInput, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const body = cleanText(input.body, MESSAGE_MAX + 1);
    if (!body) throw new AppError(HttpStatus.BAD_REQUEST, 'EMPTY_MESSAGE', 'Write a message first.');
    if (body.length > MESSAGE_MAX) throw new AppError(HttpStatus.BAD_REQUEST, 'MESSAGE_TOO_LONG', `A message can have at most ${MESSAGE_MAX} characters.`);
    let parent: { id: string; authorId: string | null; isAnnouncement: boolean } | null = null;
    if (input.parentId) {
      this.groups.require(ctx, ctx.access.reply, 'reply');
      parent = await this.topic(groupId, input.parentId);
      if (input.isAnnouncement) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_MESSAGE', 'A reply cannot be an announcement.');
      if (input.isQuestion) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_MESSAGE', 'Mark the topic as a question, not a reply.');
      if (input.poll) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_MESSAGE', 'A choice question goes in a topic, not in a reply.');
    } else if (input.isAnnouncement) {
      this.groups.require(ctx, ctx.access.announce, 'publish announcements');
    } else {
      if (!ctx.access.post && !ctx.group.archivedAt && ctx.access.reply) {
        throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'In this group only the administrators start new topics. You can reply to theirs.');
      }
      this.groups.require(ctx, ctx.access.post, 'start topics');
    }
    if (input.isAnnouncement && input.isQuestion) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_MESSAGE', 'A message is either an announcement or a question, not both.');
    let poll: { question: string; options: string[]; allowMultiple: boolean; closesAt: Date | null } | null = null;
    if (input.poll) {
      if (!ctx.access.moderate) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only the group\'s administrators and moderators can add choice questions.');
      poll = this.pollFrom(input.poll);
    }
    const tags = await this.tags(ctx, body, user);
    const fileIds = [...new Set(input.attachmentIds ?? [])];
    if (fileIds.length > MAX_MESSAGE_ATTACHMENTS) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY_FILES', `Attach at most ${MAX_MESSAGE_ATTACHMENTS} files.`);
    if (fileIds.length) {
      const own = await this.prisma.fileObject.count({ where: { id: { in: fileIds }, purpose: 'GROUP_ATTACHMENT', uploadedById: user.id, communicationGroupAttachment: null } });
      if (own !== fileIds.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_FILES', 'One of the files cannot be attached. Upload it again.');
    }
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const m = await tx.communicationGroupMessage.create({
        data: {
          groupId, authorId: user.id, parentId: parent?.id ?? null, body, isAnnouncement: !!input.isAnnouncement, isQuestion: !!input.isQuestion,
          mentionsAll: tags.all,
          attachments: { create: fileIds.map((fileId, i) => ({ fileId, sortOrder: i })) },
          mentions: { create: tags.userIds.map((userId) => ({ userId })) },
          ...(poll && {
            poll: { create: { question: poll.question, allowMultiple: poll.allowMultiple, closesAt: poll.closesAt, options: { create: poll.options.map((label, i) => ({ label, sortOrder: i })) } } },
          }),
        },
        select: MESSAGE,
      });
      if (parent) await tx.communicationGroupMessage.update({ where: { id: parent.id }, data: { replyCount: { increment: 1 } } });
      await tx.communicationGroup.update({ where: { id: groupId }, data: { lastActivityAt: now } });
      if (input.isAnnouncement) {
        await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_ANNOUNCEMENT_POSTED', entity: 'CommunicationGroupMessage', entityId: m.id, metadata: { groupId } }, tx);
      }
      return m;
    });
    await this.notifyPosted(ctx, created, parent, user);
    await this.notifyTagged(ctx, created, tags.userIds, tags.all && !created.isAnnouncement, user);
    return this.present(created, ctx, user);
  }

  /** Edit one's own message (never someone else's, never a removed one). */
  async edit(groupId: string, messageId: string, bodyIn: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const m = await this.message(groupId, messageId);
    if (m.authorId !== user.id) throw new AppError(HttpStatus.FORBIDDEN, 'NOT_YOUR_MESSAGE', 'You can only edit your own messages.');
    if (m.deletedAt || m.hiddenAt) throw new AppError(HttpStatus.CONFLICT, 'MESSAGE_REMOVED', 'This message was removed and cannot be edited.');
    this.groups.require(ctx, !ctx.group.archivedAt, 'edit messages');
    const body = cleanText(bodyIn, MESSAGE_MAX + 1);
    if (!body) throw new AppError(HttpStatus.BAD_REQUEST, 'EMPTY_MESSAGE', 'Write a message first.');
    if (body.length > MESSAGE_MAX) throw new AppError(HttpStatus.BAD_REQUEST, 'MESSAGE_TOO_LONG', `A message can have at most ${MESSAGE_MAX} characters.`);
    const tags = await this.tags(ctx, body, user);
    const before = await this.prisma.communicationGroupMessage.findUniqueOrThrow({ where: { id: messageId }, select: { mentionsAll: true, isAnnouncement: true, mentions: { select: { userId: true } } } });
    const known = new Set(before.mentions.map((x) => x.userId));
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.communicationGroupMessageMention.deleteMany({ where: { messageId, userId: { notIn: tags.userIds } } });
      const added = tags.userIds.filter((id) => !known.has(id));
      if (added.length) await tx.communicationGroupMessageMention.createMany({ data: added.map((userId) => ({ messageId, userId })), skipDuplicates: true });
      return tx.communicationGroupMessage.update({ where: { id: messageId }, data: { body, editedAt: new Date(), mentionsAll: tags.all }, select: MESSAGE });
    });
    // Only people (or @all) newly tagged by the edit are told; each person at most once per message.
    await this.notifyTagged(ctx, updated, tags.userIds.filter((id) => !known.has(id)), tags.all && !before.mentionsAll && !before.isAnnouncement, user);
    return this.present(updated, ctx, user);
  }

  /** Delete one's own message, or (a moderator) anyone's: its text and files go; its replies stay. */
  async remove(groupId: string, messageId: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const m = await this.message(groupId, messageId);
    if (m.deletedAt) return { deleted: true };
    const mine = m.authorId === user.id;
    if (!mine) this.groups.require(ctx, ctx.access.moderate, 'delete other people\'s messages');
    else this.groups.require(ctx, !ctx.group.archivedAt, 'delete messages');
    await this.prisma.$transaction(async (tx) => {
      await tx.communicationGroupMessage.update({ where: { id: messageId }, data: { deletedAt: new Date(), body: '', pinnedAt: null } });
      await tx.communicationGroupMessageAttachment.deleteMany({ where: { messageId } });   // the files: the nightly clean-up
      if (m.parentId) await tx.communicationGroupMessage.updateMany({ where: { id: m.parentId, replyCount: { gt: 0 } }, data: { replyCount: { decrement: 1 } } });
      if (!mine) await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_MESSAGE_DELETED', entity: 'CommunicationGroupMessage', entityId: messageId, metadata: { groupId, authorId: m.authorId } }, tx);
    });
    return { deleted: true };
  }

  /** Pin or unpin a topic (moderators). A first pin tells the members (once per message, review 2026-12-13). */
  async pin(groupId: string, messageId: string, pinned: boolean, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.moderate, 'pin messages');
    const m = await this.message(groupId, messageId);
    if (m.parentId) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_MESSAGE', 'Only a topic or an announcement can be pinned, not a reply.');
    if (m.deletedAt) throw new AppError(HttpStatus.CONFLICT, 'MESSAGE_REMOVED', 'This message was deleted.');
    const wasPinned = !!m.pinnedAt;
    const updated = await this.prisma.communicationGroupMessage.update({ where: { id: messageId }, data: pinned ? { pinnedAt: new Date(), pinnedById: user.id } : { pinnedAt: null, pinnedById: null }, select: MESSAGE });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: pinned ? 'COMMUNICATION_GROUP_MESSAGE_PINNED' : 'COMMUNICATION_GROUP_MESSAGE_UNPINNED', entity: 'CommunicationGroupMessage', entityId: messageId, metadata: { groupId } });
    if (pinned && !wasPinned && !updated.hiddenAt) await this.notifyPinned(ctx, updated, user);
    return this.present(updated, ctx, user);
  }

  /** Hide a message from the members, or show it again (moderators); audited. */
  async hide(groupId: string, messageId: string, hidden: boolean, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.moderate, 'hide messages');
    const m = await this.message(groupId, messageId);
    if (m.deletedAt) throw new AppError(HttpStatus.CONFLICT, 'MESSAGE_REMOVED', 'This message was deleted.');
    const updated = await this.prisma.communicationGroupMessage.update({ where: { id: messageId }, data: hidden ? { hiddenAt: new Date(), hiddenById: user.id } : { hiddenAt: null, hiddenById: null }, select: MESSAGE });
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: hidden ? 'COMMUNICATION_GROUP_MESSAGE_HIDDEN' : 'COMMUNICATION_GROUP_MESSAGE_RESTORED', entity: 'CommunicationGroupMessage', entityId: messageId, metadata: { groupId } });
    return this.present(updated, ctx, user);
  }

  /** A member reports a message (once per message); the group's moderators are told. */
  async report(groupId: string, messageId: string, reasonIn: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    if (!ctx.role) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only members can report messages.');
    this.groups.require(ctx, !ctx.group.archivedAt, 'report messages');
    const m = await this.message(groupId, messageId);
    if (m.authorId === user.id) throw new AppError(HttpStatus.BAD_REQUEST, 'OWN_MESSAGE', 'You cannot report your own message. Edit or delete it instead.');
    if (m.deletedAt || m.hiddenAt) throw new AppError(HttpStatus.CONFLICT, 'MESSAGE_REMOVED', 'This message was already removed.');
    const reason = cleanText(reasonIn, REPORT_REASON_MAX);
    if (reason.length < 3) throw new AppError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED', 'Tell the moderators briefly what is wrong with this message.');
    try {
      await this.prisma.communicationGroupReport.create({ data: { groupId, messageId, reporterId: user.id, reason } });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_REPORTED', 'You have already reported this message. The moderators will look at it.');
      throw e;
    }
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_MESSAGE_REPORTED', entity: 'CommunicationGroupMessage', entityId: messageId, metadata: { groupId } });
    const moderators = await this.prisma.communicationGroupMember.findMany({ where: { groupId, role: { in: ['ADMIN', 'MODERATOR'] }, userId: { not: user.id } }, select: { userId: true } });
    if (moderators.length) {
      await this.notifications.notify(moderators.map((r) => r.userId), {
        category: 'DISCUSSIONS', type: 'communicationGroup.messageReported', title: `A message was reported in ${ctx.group.name}`,
        body: 'A member reported a message. Open the group\'s reports to decide what to do.', link: groupLink(groupId, 'reports'), data: { groupId },
      }, { email: false });
    }
    return { reported: true };
  }

  /** The reports (moderators), open first. */
  async reports(groupId: string, q: { status?: 'OPEN' | 'RESOLVED'; page?: number; limit?: number }, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    if (!(ctx.manager || ctx.role === 'ADMIN' || ctx.role === 'MODERATOR')) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only the group\'s moderators can see reports.');
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 20));
    const where: Prisma.CommunicationGroupReportWhereInput = { groupId, ...(q.status && { status: q.status }) };
    const [total, rows] = await Promise.all([
      this.prisma.communicationGroupReport.count({ where }),
      this.prisma.communicationGroupReport.findMany({
        where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], skip: (page - 1) * limit, take: limit,
        select: { id: true, reason: true, status: true, resolution: true, resolvedAt: true, createdAt: true, reporter: { select: PERSON }, message: { select: MESSAGE } },
      }),
    ]);
    return paginated(rows.map((r) => ({
      id: r.id, reason: r.reason, status: r.status, resolution: r.resolution, resolvedAt: r.resolvedAt, createdAt: r.createdAt,
      reporter: this.groups.person(user, groupId, r.reporter), message: this.present(r.message, ctx, user),
    })), total, page, limit);
  }

  /** Resolve a report (moderators), optionally hiding the message; every open report of that message is resolved. */
  async resolve(groupId: string, reportId: string, input: { hideMessage?: boolean; note?: string }, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.moderate, 'resolve reports');
    const r = await this.prisma.communicationGroupReport.findFirst({ where: { id: reportId, groupId }, select: { messageId: true, status: true } });
    if (!r) throw new NotFoundException('Report not found.');
    const note = cleanText(input.note, REPORT_REASON_MAX) || (input.hideMessage ? 'Message hidden' : 'No action needed');
    await this.prisma.$transaction(async (tx) => {
      if (input.hideMessage) await tx.communicationGroupMessage.updateMany({ where: { id: r.messageId, hiddenAt: null, deletedAt: null }, data: { hiddenAt: new Date(), hiddenById: user.id } });
      await tx.communicationGroupReport.updateMany({ where: { messageId: r.messageId, status: 'OPEN' }, data: { status: 'RESOLVED', resolvedById: user.id, resolvedAt: new Date(), resolution: note } });
      await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_REPORT_RESOLVED', entity: 'CommunicationGroupReport', entityId: reportId, metadata: { groupId, hidden: !!input.hideMessage } }, tx);
    });
    return { resolved: true };
  }

  /** Download a shared file (members and managers; never the file of a removed message, except for moderators). */
  async sendAttachment(groupId: string, messageId: string, attachmentId: string, user: AuthUser, res: Response) {
    const ctx = await this.groups.access(groupId, user);
    const a = await this.prisma.communicationGroupMessageAttachment.findFirst({
      where: { id: attachmentId, messageId, message: { groupId } },
      select: { message: { select: { deletedAt: true, hiddenAt: true } }, file: { select: { storageKey: true, mimeType: true, originalName: true, size: true } } },
    });
    if (!a || a.message.deletedAt || (a.message.hiddenAt && !ctx.access.moderate)) throw new NotFoundException('File not found.');
    await this.storage.send(res, a.file, { download: true });
  }

  // ── Group chat (owner 2026-12-19): reactions, choice questions, a member's card ─────────────────────────────────

  /** Add or remove one's reaction of a kind (members who may reply; never on a removed message or in an archived group). */
  async react(groupId: string, messageId: string, type: ReactionType, on: boolean, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.reply, 'react to messages');
    const m = await this.message(groupId, messageId);
    if (m.deletedAt || m.hiddenAt) throw new AppError(HttpStatus.CONFLICT, 'MESSAGE_REMOVED', 'This message was removed.');
    if (on) {
      await this.prisma.communicationGroupMessageReaction.upsert({
        where: { messageId_userId_type: { messageId, userId: user.id, type } }, create: { messageId, userId: user.id, type }, update: {},
      });
    } else {
      await this.prisma.communicationGroupMessageReaction.deleteMany({ where: { messageId, userId: user.id, type } });
    }
    const all = await this.prisma.communicationGroupMessageReaction.findMany({ where: { messageId }, select: { type: true, userId: true } });
    return { reactions: this.reactionSummary(all, user.id) };
  }

  /** Answer a choice question (members who may reply): the chosen options replace one's earlier answer. */
  async vote(groupId: string, messageId: string, optionIds: string[], user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.reply, 'answer questions');
    const { m, poll } = await this.pollOf(groupId, messageId, ctx);
    if (!pollOpen(poll)) throw new AppError(HttpStatus.CONFLICT, 'POLL_CLOSED', 'This question is closed. Answers can no longer be changed.');
    const chosen = [...new Set(optionIds)];
    const valid = new Set(poll.options.map((o) => o.id));
    if (!chosen.length || chosen.some((id) => !valid.has(id))) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_OPTION', 'Choose one of the options of this question.');
    if (!poll.allowMultiple && chosen.length > 1) throw new AppError(HttpStatus.BAD_REQUEST, 'ONE_OPTION_ONLY', 'This question takes one answer. Choose one option.');
    await this.prisma.$transaction(async (tx) => {
      await tx.communicationGroupPollVote.deleteMany({ where: { pollId: poll.id, userId: user.id } });
      await tx.communicationGroupPollVote.createMany({ data: chosen.map((optionId) => ({ pollId: poll.id, optionId, userId: user.id })) });
    });
    return this.presentMessage(groupId, m.id, ctx, user);
  }

  /** Take one's answer back (while the question is open). */
  async unvote(groupId: string, messageId: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.groups.require(ctx, ctx.access.reply, 'answer questions');
    const { m, poll } = await this.pollOf(groupId, messageId, ctx);
    if (!pollOpen(poll)) throw new AppError(HttpStatus.CONFLICT, 'POLL_CLOSED', 'This question is closed. Answers can no longer be changed.');
    await this.prisma.communicationGroupPollVote.deleteMany({ where: { pollId: poll.id, userId: user.id } });
    return this.presentMessage(groupId, m.id, ctx, user);
  }

  /**
   * Change a choice question (its author or a moderator): the wording and options only while nobody has answered;
   * the closing time at any time while open; "several answers" can become "one answer" only while nobody has answered.
   */
  async editPoll(groupId: string, messageId: string, input: PollEditInput, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const { m, poll } = await this.pollOf(groupId, messageId, ctx);
    this.groups.require(ctx, !ctx.group.archivedAt && (m.authorId === user.id || ctx.access.moderate), 'change this question');
    if (!pollOpen(poll)) throw new AppError(HttpStatus.CONFLICT, 'POLL_CLOSED', 'This question is closed and cannot be changed.');
    const answered = poll.votes.length > 0;
    const data: Prisma.CommunicationGroupPollUpdateInput = {};
    let options: string[] | null = null;
    if (input.question !== undefined || input.options !== undefined) {
      if (answered) throw new AppError(HttpStatus.CONFLICT, 'POLL_ANSWERED', 'People have already answered, so the question and its options can no longer change. Close it and ask a new one instead.');
      const clean = cleanPoll({ question: input.question ?? poll.question, options: input.options ?? poll.options.map((o) => o.label) });
      if (typeof clean === 'string') throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_POLL', clean);
      data.question = clean.question;
      options = clean.options;
    }
    if (input.allowMultiple !== undefined) {
      if (!input.allowMultiple && poll.allowMultiple && answered) {
        throw new AppError(HttpStatus.CONFLICT, 'POLL_ANSWERED', 'People have already answered, so the question cannot change to one answer only.');
      }
      data.allowMultiple = input.allowMultiple;
    }
    if (input.closesAt !== undefined) data.closesAt = this.closingTime(input.closesAt);
    await this.prisma.$transaction(async (tx) => {
      if (options) {
        await tx.communicationGroupPollOption.deleteMany({ where: { pollId: poll.id } });
        await tx.communicationGroupPollOption.createMany({ data: options.map((label, i) => ({ pollId: poll.id, label, sortOrder: i })) });
      }
      await tx.communicationGroupPoll.update({ where: { id: poll.id }, data });
    });
    return this.presentMessage(groupId, m.id, ctx, user);
  }

  /** Close a choice question now (its author or a moderator): no more answers; the results stay. */
  async closePoll(groupId: string, messageId: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const { m, poll } = await this.pollOf(groupId, messageId, ctx);
    this.groups.require(ctx, !ctx.group.archivedAt && (m.authorId === user.id || ctx.access.moderate), 'close this question');
    if (!poll.closedAt) await this.prisma.communicationGroupPoll.update({ where: { id: poll.id }, data: { closedAt: new Date(), closedById: user.id } });
    return this.presentMessage(groupId, m.id, ctx, user);
  }

  /** Who chose what (the question's author, the group's moderators and administrators, LMS managers). */
  async voters(groupId: string, messageId: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const { m, poll } = await this.pollOf(groupId, messageId, ctx);
    if (!(m.authorId === user.id || ctx.access.moderate || ctx.manager)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only the person who asked and the group\'s moderators can see who chose what.');
    }
    const votes = await this.prisma.communicationGroupPollVote.findMany({
      where: { pollId: poll.id }, orderBy: { createdAt: 'asc' }, select: { optionId: true, createdAt: true, user: { select: PERSON } },
    });
    return {
      question: poll.question,
      options: poll.options.map((o) => {
        const rows = votes.filter((v) => v.optionId === o.id);
        return { id: o.id, label: o.label, count: rows.length, voters: rows.map((v) => ({ ...this.groups.person(user, groupId, v.user), answeredAt: v.createdAt })) };
      }),
      voterCount: new Set(votes.map((v) => v.user.id)).size,
    };
  }

  /**
   * A member's card (owner 2026-12-19: click a username). Every member sees the username, picture, LMS role, group role,
   * since when and how many messages; the group's moderators and administrators and LMS managers also the full name,
   * the school and (a student) the grade; LMS managers a link to the account.
   */
  async memberCard(groupId: string, memberId: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    const row = await this.prisma.communicationGroupMember.findUnique({
      where: { groupId_userId: { groupId, userId: memberId } },
      select: { role: true, addedAt: true, user: { select: { ...PERSON, gradeLevel: true, school: { select: { name: true } } } } },
    });
    if (!row) throw new NotFoundException('This person is not a member of the group.');
    const messageCount = await this.prisma.communicationGroupMessage.count({ where: { groupId, authorId: memberId, deletedAt: null, hiddenAt: null } });
    const staff = ctx.manager || ctx.role === 'MODERATOR' || ctx.role === 'ADMIN';
    const u = row.user;
    return {
      ...this.groups.person(user, groupId, u), groupRole: row.role, memberSince: row.addedAt, messageCount,
      details: staff ? { fullName: [u.firstName, u.lastName].map((x) => x.trim()).filter(Boolean).join(' '), school: u.school?.name ?? null, gradeLevel: u.gradeLevel } : null,
      accountLink: ctx.manager ? `/admin/users/${u.id}` : null,
    };
  }

  private reactionSummary(rows: { type: string; userId: string }[], viewerId: string) {
    return REACTION_TYPES.map((type) => {
      const of = rows.filter((r) => r.type === type);
      return { type, count: of.length, mine: of.some((r) => r.userId === viewerId) };
    }).filter((r) => r.count > 0);
  }

  private presentPoll(p: NonNullable<MessageRow['poll']>, m: MessageRow, ctx: GroupCtx, viewer: AuthUser) {
    const open = pollOpen(p) && !ctx.group.archivedAt;
    const mine = new Set(p.votes.filter((v) => v.userId === viewer.id).map((v) => v.optionId));
    const author = !!m.authorId && m.authorId === viewer.id;
    return {
      id: p.id, question: p.question, allowMultiple: p.allowMultiple, closesAt: p.closesAt, closedAt: p.closedAt, open,
      options: p.options.map((o) => ({ id: o.id, label: o.label, count: p.votes.filter((v) => v.optionId === o.id).length, mine: mine.has(o.id) })),
      voterCount: new Set(p.votes.map((v) => v.userId)).size,
      can: {
        vote: open && ctx.access.reply,
        edit: open && (author || ctx.access.moderate),
        editOptions: open && (author || ctx.access.moderate) && p.votes.length === 0,
        close: open && (author || ctx.access.moderate),
        seeVoters: author || ctx.access.moderate || ctx.manager,
      },
    };
  }

  private async presentMessage(groupId: string, messageId: string, ctx: GroupCtx, user: AuthUser) {
    const m = await this.prisma.communicationGroupMessage.findFirstOrThrow({ where: { id: messageId, groupId }, select: MESSAGE });
    return this.present(m, ctx, user);
  }

  private async pollOf(groupId: string, messageId: string, ctx: GroupCtx) {
    const m = await this.prisma.communicationGroupMessage.findFirst({
      where: { id: messageId, groupId },
      select: {
        id: true, authorId: true, deletedAt: true, hiddenAt: true,
        poll: {
          select: {
            id: true, question: true, allowMultiple: true, closesAt: true, closedAt: true,
            options: { orderBy: { sortOrder: 'asc' }, select: { id: true, label: true } }, votes: { select: { userId: true } },
          },
        },
      },
    });
    if (!m || !m.poll || m.deletedAt || (m.hiddenAt && !ctx.access.moderate)) throw new NotFoundException('Question not found.');
    return { m, poll: m.poll };
  }

  private pollFrom(input: PollInput) {
    const clean = cleanPoll(input);
    if (typeof clean === 'string') throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_POLL', clean);
    return { ...clean, allowMultiple: !!input.allowMultiple, closesAt: this.closingTime(input.closesAt ?? null) };
  }

  private closingTime(value: string | null): Date | null {
    if (value === null || value === '') return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_POLL', 'Give the closing time as a date and time.');
    if (d.getTime() <= Date.now()) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_POLL', 'The closing time must be in the future.');
    return d;
  }

  /**
   * The @tags of a message: the members tagged by username (any other name stays plain text) and @all, which only the
   * group's moderators and administrators may use (refused with a reason for anyone else). Never oneself.
   */
  private async tags(ctx: GroupCtx, body: string, user: AuthUser): Promise<{ userIds: string[]; all: boolean }> {
    const found = mentionsIn(body);
    if (found.all && !ctx.access.moderate) {
      throw new AppError(HttpStatus.FORBIDDEN, 'MENTION_ALL_FORBIDDEN', 'Only the group\'s administrators and moderators can tag @all. Tag people by their username instead.');
    }
    if (!found.usernames.length) return { userIds: [], all: found.all };
    const members = await this.prisma.communicationGroupMember.findMany({
      where: { groupId: ctx.group.id, userId: { not: user.id }, user: { ...NOT_ARCHIVED, username: { in: found.usernames, mode: 'insensitive' } } },
      select: { userId: true },
    });
    return { userIds: members.map((r) => r.userId), all: found.all };
  }

  /** "@<username> tagged you in <group>": in-app, once per message and person; @all tells every other member. */
  private async notifyTagged(ctx: GroupCtx, m: MessageRow, userIds: string[], everyone: boolean, user: AuthUser) {
    const groupId = ctx.group.id;
    let targets = userIds;
    if (everyone) targets = (await this.prisma.communicationGroupMember.findMany({ where: { groupId, userId: { not: user.id }, user: NOT_ARCHIVED }, select: { userId: true } })).map((r) => r.userId);
    if (!targets.length) return;
    const told = new Set((await this.prisma.notification.findMany({
      where: { type: 'communicationGroup.mention', userId: { in: targets }, data: { path: ['messageId'], equals: m.id } },
      select: { userId: true },
    })).map((n) => n.userId));
    const fresh = targets.filter((id) => !told.has(id));
    if (!fresh.length) return;
    await this.notifications.notify(fresh, {
      category: 'DISCUSSIONS', type: 'communicationGroup.mention',
      title: everyone ? `@${user.username} tagged everyone in ${ctx.group.name}` : `@${user.username} tagged you in ${ctx.group.name}`,
      body: preview(m.body, 200), link: groupLink(groupId, 'discussions'), data: { groupId, messageId: m.id, topicId: m.parentId ?? m.id },
    }, { email: false });
  }

  // ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────────────

  private async message(groupId: string, messageId: string) {
    const m = await this.prisma.communicationGroupMessage.findFirst({ where: { id: messageId, groupId }, select: { id: true, authorId: true, parentId: true, deletedAt: true, hiddenAt: true, pinnedAt: true } });
    if (!m) throw new NotFoundException('Message not found.');
    return m;
  }

  private async topic(groupId: string, messageId: string) {
    const m = await this.prisma.communicationGroupMessage.findFirst({ where: { id: messageId, groupId }, select: { id: true, authorId: true, parentId: true, isAnnouncement: true, deletedAt: true } });
    if (!m) throw new NotFoundException('Message not found.');
    if (m.parentId) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_MESSAGE', 'Reply to the topic, not to a reply.');
    return m;
  }

  /** "Pinned in <group>": every other member, in-app, once per message (an unpin and a new pin tell nobody twice). */
  private async notifyPinned(ctx: GroupCtx, m: MessageRow, user: AuthUser) {
    const groupId = ctx.group.id;
    const eventKey = pinNotificationKey(m.id);
    const already = await this.prisma.notification.count({ where: { type: 'communicationGroup.pinned', data: { path: ['eventKey'], equals: eventKey } } });
    if (already) return;
    const members = (await this.prisma.communicationGroupMember.findMany({ where: { groupId, userId: { not: user.id } }, select: { userId: true } })).map((r) => r.userId);
    if (!members.length) return;
    await this.notifications.notify(members, {
      category: 'DISCUSSIONS', type: 'communicationGroup.pinned',
      title: m.isAnnouncement ? `Important announcement in ${ctx.group.name}` : `Pinned in ${ctx.group.name}`,
      body: preview(m.body, 200), link: groupLink(groupId, m.isAnnouncement ? 'announcements' : 'discussions'), data: { groupId, messageId: m.id, eventKey },
    }, { email: false });
  }

  /**
   * Notifications (in-app; e-mail only for announcements, by each member's preferences):
   *  - an announcement: every member;
   *  - a reply: the topic's author;
   *  - a new topic: every member, at most once per group and hour ("new messages in …"), so nobody is flooded.
   */
  private async notifyPosted(ctx: GroupCtx, m: MessageRow, parent: { authorId: string | null } | null, user: AuthUser) {
    const groupId = ctx.group.id;
    if (parent) {
      if (parent.authorId && parent.authorId !== user.id) {
        const still = await this.prisma.communicationGroupMember.count({ where: { groupId, userId: parent.authorId } });
        if (still) {
          await this.notifications.notify([parent.authorId], {
            category: 'DISCUSSIONS', type: 'communicationGroup.reply', title: `New reply in ${ctx.group.name}`,
            body: preview(m.body, 200), link: groupLink(groupId, 'discussions'), data: { groupId, messageId: m.parentId ?? m.id },
          }, { email: false });
        }
      }
      return;
    }
    const members = (await this.prisma.communicationGroupMember.findMany({ where: { groupId, userId: { not: user.id } }, select: { userId: true } })).map((r) => r.userId);
    if (!members.length) return;
    if (m.isAnnouncement) {
      await this.notifications.notify(members, {
        category: 'DISCUSSIONS', type: 'communicationGroup.announcement', title: `Announcement in ${ctx.group.name}`,
        body: preview(m.body, 300), link: groupLink(groupId, 'announcements'), data: { groupId, messageId: m.id },
      });
      return;
    }
    // Each member at most once per group and hour. Checked without holding a transaction (a rare duplicate in a race is
    // harmless; a held connection on every post is not).
    const eventKey = postsNotificationKey(groupId, new Date());
    const told = new Set((await this.prisma.notification.findMany({
      where: { type: 'communicationGroup.newMessages', userId: { in: members }, data: { path: ['eventKey'], equals: eventKey } }, select: { userId: true },
    })).map((n) => n.userId));
    const fresh = members.filter((id) => !told.has(id));
    if (!fresh.length) return;
    await this.notifications.notify(fresh, {
      category: 'DISCUSSIONS', type: 'communicationGroup.newMessages', title: `New messages in ${ctx.group.name}`,
      body: 'Members are talking in your group. Open it to read the new messages.', link: groupLink(groupId, 'discussions'), data: { groupId, eventKey },
    }, { email: false });
  }
}
