/**
 * Communication Groups (owner 2026-12-13): e-mail to a group — every member, or chosen members — through the existing
 * outbox (EmailJob + one EmailDelivery per person: privacy, retries with back-off, delivery status, failures recorded).
 * The address list is read from the members at sending time; nobody types or sees the others' addresses.
 * Never twice: the sender's one-time key is EmailJob.idempotencyKey (unique); the same key from the same sender and group
 * returns the first sending, any other use of it is refused.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { paginated } from '../common/pagination.js';
import { StorageService } from '../common/storage/storage.service.js';
import { EmailWorker } from '../email/email.worker.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CommunicationGroupsService, type GroupCtx } from './communication-groups.service.js';
import {
  EMAIL_BODY_MAX, EMAIL_BODY_MIN, EMAIL_SUBJECT_MAX, EMAIL_SUBJECT_MIN, MAX_EMAIL_ATTACHMENTS, cleanText, displayNameFor, isUsableEmail, preview, redactEmails,
} from './communication-groups.rules.js';

const CHUNK = 500;

export interface SendGroupEmailInput {
  idempotencyKey: string; subject: string; body: string;
  /** Chosen members only; none = every member. */
  recipientUserIds?: string[];
  attachmentIds?: string[];
}

@Injectable()
export class GroupEmailsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groups: CommunicationGroupsService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly worker: EmailWorker,
  ) {}

  private allowed(ctx: GroupCtx) {
    if (ctx.group.archivedAt) this.groups.require(ctx, false, 'send e-mails');
    if (!ctx.access.email) {
      throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', ctx.role === 'ADMIN'
        ? 'E-mailing this group is reserved for LMS administrators. Ask one to allow the group\'s administrators to e-mail it.'
        : 'Only the group\'s administrators can e-mail the group.');
    }
  }

  /** Upload a document to attach (the existing e-mail attachment rules: PDF, Word, PowerPoint or pictures, 10 MB). */
  async upload(groupId: string, file: Express.Multer.File | undefined, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.allowed(ctx);
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'FILE_REQUIRED', 'Choose a document to attach (PDF, Word, PowerPoint or a picture, at most 10 MB).');
    const stored = await this.storage.store(file, 'EMAIL_ATTACHMENT', user.id);
    return { id: stored.id, name: stored.originalName, mimeType: stored.mimeType, size: stored.size };
  }

  /** Send: one e-mail per member with a usable address, queued in one transaction; the outbox delivers it. */
  async send(groupId: string, input: SendGroupEmailInput, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.allowed(ctx);
    const subject = cleanText(input.subject, EMAIL_SUBJECT_MAX + 1).replace(/\s+/g, ' ');
    const body = cleanText(input.body, EMAIL_BODY_MAX + 1);
    if (subject.length < EMAIL_SUBJECT_MIN || subject.length > EMAIL_SUBJECT_MAX) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_EMAIL', `Write a subject of ${EMAIL_SUBJECT_MIN} to ${EMAIL_SUBJECT_MAX} characters.`);
    if (body.length < EMAIL_BODY_MIN || body.length > EMAIL_BODY_MAX) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_EMAIL', `Write a message of ${EMAIL_BODY_MIN} to ${EMAIL_BODY_MAX} characters.`);

    // The same key again: the first sending (from the same sender and group), never a second one.
    const existing = await this.prisma.emailJob.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true, createdById: true, communicationGroupEmail: { select: { id: true, groupId: true } } } });
    if (existing) return this.replay(existing, groupId, user);

    const chosen = input.recipientUserIds?.length ? [...new Set(input.recipientUserIds)] : null;
    const members = await this.prisma.communicationGroupMember.findMany({
      where: { groupId, ...(chosen && { userId: { in: chosen } }) },
      select: { user: { select: { id: true, email: true, accountStatus: true } } },
    });
    if (chosen && members.length !== chosen.length) throw new AppError(HttpStatus.BAD_REQUEST, 'NOT_MEMBERS', 'Some of the chosen people are no longer members of the group. Reload the list and choose again.');
    const recipients = new Map<string, { email: string; userId: string }>();
    for (const m of members) {
      const email = m.user.email?.trim().toLowerCase();
      if (m.user.accountStatus === 'ACTIVE' && isUsableEmail(email) && !recipients.has(email)) recipients.set(email, { email, userId: m.user.id });
    }
    if (!recipients.size) throw new AppError(HttpStatus.CONFLICT, 'NO_RECIPIENTS', 'None of these members has an e-mail address the LMS can send to.');

    const fileIds = [...new Set(input.attachmentIds ?? [])];
    if (fileIds.length > MAX_EMAIL_ATTACHMENTS) throw new AppError(HttpStatus.BAD_REQUEST, 'TOO_MANY_FILES', `Attach at most ${MAX_EMAIL_ATTACHMENTS} documents.`);
    if (fileIds.length) {
      const own = await this.prisma.fileObject.count({ where: { id: { in: fileIds }, purpose: 'EMAIL_ATTACHMENT', uploadedById: user.id } });
      if (own !== fileIds.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_FILES', 'One of the documents cannot be attached. Upload it again.');
    }
    const list = [...recipients.values()];
    try {
      const sent = await this.prisma.$transaction(async (tx) => {
        // html stays empty: the outbox renders each e-mail with the ROF design and "Hello <first name>".
        const job = await tx.emailJob.create({
          data: {
            idempotencyKey: input.idempotencyKey, subject, body, status: 'PENDING', totalRecipients: list.length, createdById: user.id,
            attachments: { create: fileIds.map((fileId, i) => ({ fileId, sortOrder: i })) },
          },
          select: { id: true },
        });
        for (let i = 0; i < list.length; i += CHUNK) {
          await tx.emailDelivery.createMany({ data: list.slice(i, i + CHUNK).map((r) => ({ jobId: job.id, recipientEmail: r.email, recipientId: r.userId })) });
        }
        const ge = await tx.communicationGroupEmail.create({ data: { groupId, jobId: job.id, sentById: user.id, toAll: !chosen, recipientCount: list.length }, select: { id: true } });
        await this.audit.log({
          actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_EMAIL_SENT', entity: 'CommunicationGroup', entityId: groupId,
          metadata: { emailId: ge.id, jobId: job.id, recipients: list.length, toAll: !chosen, attachments: fileIds.length },
        }, tx);
        return ge.id;
      }, { timeout: 60_000 });
      return { ...(await this.detail(groupId, sent, {}, user)), alreadyExisted: false };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const raced = await this.prisma.emailJob.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true, createdById: true, communicationGroupEmail: { select: { id: true, groupId: true } } } });
        if (raced) return this.replay(raced, groupId, user);
      }
      throw e;
    }
  }

  private async replay(job: { createdById: string | null; communicationGroupEmail: { id: string; groupId: string } | null }, groupId: string, user: AuthUser) {
    if (!job.communicationGroupEmail || job.communicationGroupEmail.groupId !== groupId || job.createdById !== user.id) {
      throw new AppError(HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED', 'This sending key was already used for another e-mail. Reload the page and send again.');
    }
    return { ...(await this.detail(groupId, job.communicationGroupEmail.id, {}, user)), alreadyExisted: true };
  }

  /** The group's e-mail history (the group's administrators and managers). */
  async history(groupId: string, q: { page?: number; limit?: number }, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    if (!ctx.access.emailHistory) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only the group\'s administrators can see its e-mails.');
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 20));
    const [total, rows] = await Promise.all([
      this.prisma.communicationGroupEmail.count({ where: { groupId } }),
      this.prisma.communicationGroupEmail.findMany({
        where: { groupId }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
        select: {
          id: true, toAll: true, recipientCount: true, createdAt: true, sentBy: { select: { id: true, username: true, firstName: true, lastName: true, role: true, avatarFileId: true } },
          job: { select: { subject: true, body: true, status: true, sentCount: true, failedCount: true, totalRecipients: true, _count: { select: { attachments: true } } } },
        },
      }),
    ]);
    return paginated(rows.map((r) => ({
      id: r.id, subject: r.job.subject, preview: preview(r.job.body), toAll: r.toAll, recipientCount: r.recipientCount, createdAt: r.createdAt,
      sentBy: this.groups.person(user, groupId, r.sentBy), status: r.job.status, sent: r.job.sentCount, failed: r.job.failedCount,
      waiting: Math.max(0, r.job.totalRecipients - r.job.sentCount - r.job.failedCount), attachments: r.job._count.attachments,
    })), total, page, limit);
  }

  /**
   * One e-mail: its text, counts and each person's delivery (status, attempts, the provider's error). The members'
   * addresses only for managers (review 2026-12-13): a group administrator who is not an LMS administrator sees the
   * names and the status, never an address (also taken out of the provider's error).
   */
  async detail(groupId: string, emailId: string, q: { status?: 'PENDING' | 'SENT' | 'FAILED'; page?: number; limit?: number }, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    if (!ctx.access.emailHistory) throw new AppError(HttpStatus.FORBIDDEN, 'GROUP_FORBIDDEN', 'Only the group\'s administrators can see its e-mails.');
    const e = await this.prisma.communicationGroupEmail.findFirst({
      where: { id: emailId, groupId },
      select: {
        id: true, toAll: true, recipientCount: true, createdAt: true, jobId: true, sentBy: { select: { id: true, username: true, firstName: true, lastName: true, role: true, avatarFileId: true } },
        job: { select: { subject: true, body: true, status: true, sentCount: true, failedCount: true, totalRecipients: true, attachments: { orderBy: { sortOrder: 'asc' }, select: { file: { select: { originalName: true, size: true } } } } } },
      },
    });
    if (!e) throw new NotFoundException('E-mail not found.');
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const where: Prisma.EmailDeliveryWhereInput = { jobId: e.jobId, ...(q.status && { status: q.status }) };
    const [total, deliveries] = await Promise.all([
      this.prisma.emailDelivery.count({ where }),
      this.prisma.emailDelivery.findMany({
        where, orderBy: [{ status: 'asc' }, { recipientEmail: 'asc' }], skip: (page - 1) * limit, take: limit,
        select: { id: true, recipientEmail: true, recipientId: true, status: true, attempts: true, errorMessage: true, attemptedAt: true },
      }),
    ]);
    const addresses = ctx.manager;
    const people = new Map((await this.prisma.user.findMany({
      where: { id: { in: deliveries.map((d) => d.recipientId).filter((x): x is string => !!x) } }, select: { id: true, firstName: true, lastName: true, username: true, role: true },
    })).map((u) => [u.id, u]));
    return {
      id: e.id, subject: e.job.subject, body: e.job.body, toAll: e.toAll, recipientCount: e.recipientCount, createdAt: e.createdAt,
      sentBy: this.groups.person(user, groupId, e.sentBy), status: e.job.status, sent: e.job.sentCount, failed: e.job.failedCount,
      waiting: Math.max(0, e.job.totalRecipients - e.job.sentCount - e.job.failedCount),
      attachments: e.job.attachments.map((a) => ({ name: a.file.originalName, size: a.file.size })),
      deliveries: paginated(deliveries.map((d) => { const u = d.recipientId ? people.get(d.recipientId) : undefined; return {
        id: d.id, email: addresses ? d.recipientEmail : null, name: u ? displayNameFor(user, u) : null, username: u?.username ?? null,
        status: d.status, attempts: d.attempts, error: addresses ? d.errorMessage : redactEmails(d.errorMessage), attemptedAt: d.attemptedAt,
      }; }), total, page, limit),
    };
  }

  /** Send again the deliveries that failed (never the ones that went out). */
  async retry(groupId: string, emailId: string, user: AuthUser) {
    const ctx = await this.groups.access(groupId, user);
    this.allowed(ctx);
    const e = await this.prisma.communicationGroupEmail.findFirst({ where: { id: emailId, groupId }, select: { jobId: true } });
    if (!e) throw new NotFoundException('E-mail not found.');
    const { count } = await this.prisma.emailDelivery.updateMany({
      where: { jobId: e.jobId, status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), errorMessage: null, lockedAt: null },
    });
    if (count) await this.worker.refreshJob(e.jobId);
    await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'COMMUNICATION_GROUP_EMAIL_RETRIED', entity: 'CommunicationGroup', entityId: groupId, metadata: { emailId, retried: count } });
    return { retried: count };
  }
}
