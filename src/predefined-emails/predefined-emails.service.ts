/**
 * Predefined e-mails (owner 2026-12-09).
 *
 *  - Administrators (email.bulkSend) write e-mails in advance — the first is the ROC 2027 Q&A — laid out under the ROF
 *    letterhead (predefined-email-format.ts), attach documents, and choose who may send them: emails.sendPredefined,
 *    given one person at a time (a global GRANT override: audited, optional end date, revocable) to a Coach, Head Coach,
 *    ROF Staff or Teacher. Administrators hold it by default. Never a student.
 *  - A sender picks any directory school (registered for the competition or not) and SEES its addresses before sending
 *    (the school's directory e-mails, its active teachers, and for the current competition edition the registration's
 *    coordinating teacher, contact person and head teacher), LMS people, or typed addresses; unticks or adds any.
 *  - Sending creates one e-mail job: the HTML and text as previewed, the e-mail's documents plus the sender's extra
 *    ones, one delivery per address (case-insensitive, once each). The outbox worker sends them with the documents
 *    attached, with retries; the delivery log shows each address's status.
 *  - Audit metadata never contains addresses or the text: ids, names of e-mails, counts.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import { PermissionService } from '../auth/permission.service.js';
import type { AuthUser, CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { StorageService } from '../common/storage/storage.service.js';
import { fieldErrors } from '../competitions/registrations.service.js';
import { loadEmailBrand } from '../email/email-brand.js';
import { Prisma } from '../generated/prisma/client.js';
import { PermissionOverridesService } from '../permission-overrides/permission-overrides.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { isEmailAddress, renderPredefinedEmail } from './predefined-email-format.js';

export const SEND_PERMISSION = 'emails.sendPredefined';
const MAX_ATTACHMENTS = 10;
const MAX_EXTRA = 5;
const MAX_RECIPIENTS = 2000;
const CHUNK = 500;
/** Who can be given sending access (Administrators have it already; students never). */
const SENDER_ROLES = ['TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF'] as const;

export type AddressSource = 'SCHOOL' | 'MAIN_TEACHER' | 'TEACHER' | 'COORDINATOR' | 'CONTACT' | 'HEAD_TEACHER';

const EMAIL_SELECT = {
  id: true, name: true, subject: true, body: true, isActive: true, updatedAt: true, updatedById: true,
  attachments: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { id: true, file: { select: { originalName: true, mimeType: true, size: true } } } },
} satisfies Prisma.PredefinedEmailSelect;

const JOB_SELECT = {
  id: true, subject: true, status: true, totalRecipients: true, sentCount: true, failedCount: true, createdAt: true, completedAt: true,
  predefinedEmail: { select: { name: true } },
  createdBy: { select: { firstName: true, lastName: true } },
  attachments: { orderBy: { sortOrder: 'asc' }, select: { file: { select: { originalName: true } } } },
} satisfies Prisma.EmailJobSelect;

const personName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();
const ins = { mode: 'insensitive' as const };

@Injectable()
export class PredefinedEmailsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly overrides: PermissionOverridesService,
    private readonly permissions: PermissionService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  // ── Predefined e-mails (email.bulkSend) ────────────────────────────────────────────────────────────────────────

  private async out(rows: Array<Prisma.PredefinedEmailGetPayload<{ select: typeof EMAIL_SELECT }>>) {
    const ids = [...new Set(rows.map((r) => r.updatedById).filter((x): x is string => !!x))];
    const names = new Map((ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } }) : [])
      .map((u) => [u.id, personName(u)]));
    return rows.map((r) => ({
      id: r.id, name: r.name, subject: r.subject, body: r.body, isActive: r.isActive, updatedAt: r.updatedAt,
      updatedBy: r.updatedById ? names.get(r.updatedById) ?? null : null,
      attachments: r.attachments.map((a) => ({ id: a.id, name: a.file.originalName, mimeType: a.file.mimeType, size: a.file.size })),
    }));
  }

  private async one(id: string) {
    const r = await this.prisma.predefinedEmail.findUnique({ where: { id }, select: EMAIL_SELECT });
    if (!r) throw new NotFoundException('This e-mail does not exist.');
    return (await this.out([r]))[0];
  }

  async list(activeOnly: boolean) {
    const rows = await this.prisma.predefinedEmail.findMany({
      where: activeOnly ? { isActive: true } : {}, select: EMAIL_SELECT, orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    return { data: await this.out(rows) };
  }

  private static clean(dto: { name?: string; subject?: string; body?: string }) {
    const errors: Record<string, string> = {};
    const name = dto.name?.trim(), subject = dto.subject?.trim(), body = dto.body?.replace(/\r\n?/g, '\n').trim();
    if (dto.name !== undefined && (!name || name.length > 120)) errors.name = 'Give a name (up to 120 characters).';
    if (dto.subject !== undefined && (!subject || subject.length > 200)) errors.subject = 'Give a subject (up to 200 characters).';
    if (dto.body !== undefined && (!body || body.length > 50_000)) errors.body = 'Write the e-mail (up to 50,000 characters).';
    if (Object.keys(errors).length) throw fieldErrors(errors);
    return { name, subject, body };
  }

  async create(dto: { name: string; subject: string; body: string }, caller: CallerCtx) {
    const v = PredefinedEmailsService.clean(dto);
    const created = await this.prisma.$transaction(async (tx) => {
      const r = await tx.predefinedEmail.create({
        data: { name: v.name!, subject: v.subject!, body: v.body!, createdById: caller.id, updatedById: caller.id }, select: { id: true, name: true },
      });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'PREDEFINED_EMAIL_CREATED', entity: 'PredefinedEmail', entityId: r.id, metadata: { name: r.name } }, tx);
      return r;
    });
    return this.one(created.id);
  }

  async update(id: string, dto: { name?: string; subject?: string; body?: string; isActive?: boolean }, caller: CallerCtx) {
    await this.one(id);
    const v = PredefinedEmailsService.clean(dto);
    const fields = Object.keys(dto).filter((k) => ['name', 'subject', 'body', 'isActive'].includes(k));
    await this.prisma.$transaction(async (tx) => {
      await tx.predefinedEmail.update({
        where: { id },
        data: {
          ...(v.name !== undefined && { name: v.name }), ...(v.subject !== undefined && { subject: v.subject }), ...(v.body !== undefined && { body: v.body }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }), updatedById: caller.id,
        },
      });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'PREDEFINED_EMAIL_UPDATED', entity: 'PredefinedEmail', entityId: id, metadata: { fields } }, tx);
    });
    return this.one(id);
  }

  async addAttachment(id: string, file: Express.Multer.File | undefined, caller: CallerCtx) {
    const e = await this.one(id);
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_FILE', 'Choose a document to attach.');
    if (e.attachments.length >= MAX_ATTACHMENTS) {
      throw new AppError(HttpStatus.CONFLICT, 'TOO_MANY_ATTACHMENTS', `An e-mail can carry at most ${MAX_ATTACHMENTS} documents. Remove one first.`);
    }
    const stored = await this.storage.store(file, 'EMAIL_ATTACHMENT', caller.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.predefinedEmailAttachment.create({ data: { emailId: id, fileId: stored.id, sortOrder: e.attachments.length } });
      await tx.predefinedEmail.update({ where: { id }, data: { updatedById: caller.id } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'PREDEFINED_EMAIL_ATTACHMENT_ADDED', entity: 'PredefinedEmail', entityId: id,
        metadata: { fileId: stored.id, name: stored.originalName, size: stored.size },
      }, tx);
    });
    return this.one(id);
  }

  async removeAttachment(id: string, attachmentId: string, caller: CallerCtx) {
    const a = await this.prisma.predefinedEmailAttachment.findFirst({ where: { id: attachmentId, emailId: id }, select: { id: true, fileId: true } });
    if (!a) throw new NotFoundException('This document is not attached to this e-mail.');
    await this.prisma.$transaction(async (tx) => {
      // The file stays while earlier sendings refer to it (their delivery log names it); otherwise the nightly clean-up removes it.
      await tx.predefinedEmailAttachment.delete({ where: { id: a.id } });
      await tx.predefinedEmail.update({ where: { id }, data: { updatedById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'PREDEFINED_EMAIL_ATTACHMENT_REMOVED', entity: 'PredefinedEmail', entityId: id, metadata: { fileId: a.fileId } }, tx);
    });
    return this.one(id);
  }

  /** One document of an active e-mail (senders check it before sending; Administrators any e-mail's). */
  async sendAttachment(id: string, attachmentId: string, viewer: AuthUser, res: Response, inline: boolean) {
    const manage = this.permissions.has(viewer, 'email.bulkSend');
    const a = await this.prisma.predefinedEmailAttachment.findFirst({
      where: { id: attachmentId, emailId: id, ...(!manage && { email: { isActive: true } }) },
      select: { file: { select: { id: true, storageKey: true, originalName: true, mimeType: true, size: true } } },
    });
    if (!a) throw new NotFoundException('This document is not available.');
    return this.storage.send(res, a.file as never, { download: !inline });
  }

  async preview(subject: string, body: string) {
    const brand = await loadEmailBrand(this.settings, this.config);
    return renderPredefinedEmail(subject.trim(), body, { organization: brand.organization, appUrl: brand.appUrl, contactEmail: brand.contactEmail });
  }

  // ── Who may send (email.bulkSend) ──────────────────────────────────────────────────────────────────────────────

  async senders() {
    const now = new Date();
    const rows = await this.prisma.userPermissionOverride.findMany({
      where: { permission: SEND_PERMISSION, effect: 'GRANT', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: {
        id: true, reason: true, expiresAt: true, createdAt: true,
        user: { select: { id: true, firstName: true, lastName: true, username: true, role: true } }, createdBy: { select: { firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return {
      data: rows.map((r) => ({
        overrideId: r.id, user: { id: r.user.id, name: personName(r.user), username: r.user.username, role: r.user.role },
        reason: r.reason, expiresAt: r.expiresAt, grantedAt: r.createdAt, grantedBy: r.createdBy ? personName(r.createdBy) : null,
      })),
    };
  }

  async senderCandidates(q: string) {
    const s = q.trim();
    if (s.length < 2) return { data: [] };
    const rows = await this.prisma.user.findMany({
      where: {
        role: { in: [...SENDER_ROLES] }, isActive: true,
        OR: [{ firstName: { contains: s, ...ins } }, { lastName: { contains: s, ...ins } }, { username: { contains: s, ...ins } }, { email: { contains: s, ...ins } }],
      },
      select: { id: true, firstName: true, lastName: true, username: true, role: true, school: { select: { name: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 20,
    });
    return { data: rows.map((u) => ({ id: u.id, name: personName(u), username: u.username, role: u.role, school: u.school?.name ?? null })) };
  }

  async grantSender(userId: string, reason: string, expiresAt: string | undefined, caller: CallerCtx) {
    const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!target) throw new NotFoundException('This account does not exist.');
    if (!(SENDER_ROLES as readonly string[]).includes(target.role)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'OVERRIDE_NOT_ALLOWED', target.role === 'ADMIN' || target.role === 'SUPER_ADMIN'
        ? 'Administrators can already send predefined e-mails.'
        : 'Only coaches, Head Coaches, ROF Staff and teachers can be given access to send predefined e-mails.');
    }
    const now = new Date();
    const live = await this.prisma.userPermissionOverride.findFirst({
      where: { userId, permission: SEND_PERMISSION, effect: 'GRANT', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true },
    });
    if (live) throw new AppError(HttpStatus.CONFLICT, 'ALREADY_A_SENDER', 'This person can already send predefined e-mails.');
    // An ordinary individual override: the override policy refuses students, Super Admins and the caller themselves.
    await this.overrides.create(userId, { permission: SEND_PERMISSION, effect: 'GRANT', reason, ...(expiresAt && { expiresAt }) } as never, caller);
    return this.senders();
  }

  async revokeSender(overrideId: string, caller: CallerCtx) {
    const o = await this.prisma.userPermissionOverride.findFirst({ where: { id: overrideId, permission: SEND_PERMISSION, effect: 'GRANT' }, select: { userId: true } });
    if (!o) throw new NotFoundException('This sending access does not exist.');
    await this.overrides.revoke(o.userId, overrideId, caller);
    return this.senders();
  }

  // ── Recipients (emails.sendPredefined) ─────────────────────────────────────────────────────────────────────────

  /** The competition edition whose registrations count: the open one, else the latest. */
  private async currentEditionId(): Promise<string | null> {
    const e = await this.prisma.competitionEdition.findFirst({ orderBy: [{ status: 'asc' }, { year: 'desc' }], where: { status: 'OPEN' }, select: { id: true } })
      ?? await this.prisma.competitionEdition.findFirst({ orderBy: { year: 'desc' }, select: { id: true } });
    return e?.id ?? null;
  }

  async schools(q: { q?: string; district?: string; registered?: string; page?: number; limit?: number }) {
    const page = Math.max(1, Number(q.page) || 1), limit = Math.min(50, Math.max(1, Number(q.limit) || 20));
    const editionId = await this.currentEditionId();
    const s = q.q?.trim();
    const registeredWhere: Prisma.SchoolWhereInput = editionId ? { competitionRegistrations: { some: { editionId } } } : { id: { in: [] } };
    const where: Prisma.SchoolWhereInput = {
      isActive: true,
      ...(s && { OR: [{ name: { contains: s, ...ins } }, { code: { contains: s, ...ins } }] }),
      ...(q.district?.trim() && { district: { equals: q.district.trim(), ...ins } }),
      ...(q.registered === 'true' && registeredWhere),
      ...(q.registered === 'false' && { NOT: registeredWhere }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.school.count({ where }),
      this.prisma.school.findMany({
        where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
        select: {
          id: true, name: true, code: true, province: true, district: true, sector: true,
          _count: { select: { contacts: { where: { type: 'EMAIL', removedAt: null } }, teachers: { where: { isActive: true } } } },
          ...(editionId && { competitionRegistrations: { where: { editionId }, select: { id: true }, take: 1 } }),
        },
      }),
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id, name: r.name, code: r.code, province: r.province, district: r.district, sector: r.sector,
        registered: !!(r as { competitionRegistrations?: unknown[] }).competitionRegistrations?.length,
        emailCount: r._count.contacts + r._count.teachers,
      })),
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Every address the school can be reached at, once each, in this order: directory, teachers (main first), registration. */
  async schoolAddresses(schoolId: string) {
    const school = await this.prisma.school.findFirst({
      where: { id: schoolId, isActive: true },
      select: {
        id: true, name: true, code: true, district: true,
        contacts: { where: { type: 'EMAIL', removedAt: null }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }], select: { value: true, label: true } },
        teachers: {
          where: { isActive: true, teacher: { isActive: true } }, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
          select: { role: true, teacher: { select: { firstName: true, lastName: true, email: true } } },
        },
      },
    });
    if (!school) throw new NotFoundException('This school is not in the directory.');
    const editionId = await this.currentEditionId();
    const reg = editionId ? await this.prisma.competitionRegistration.findFirst({
      where: { editionId, schoolId },
      select: {
        coordinatorFirstName: true, coordinatorLastName: true, coordinatorEmail: true, contactFirstName: true, contactLastName: true, contactEmail: true,
        headTeacherFirstName: true, headTeacherLastName: true, headTeacherEmail: true,
      },
    }) : null;
    const out: Array<{ email: string; name: string | null; source: AddressSource }> = [];
    const seen = new Set<string>();
    const add = (email: string | null | undefined, name: string | null, source: AddressSource) => {
      const e = email?.trim();
      if (!e || !isEmailAddress(e) || seen.has(e.toLowerCase())) return;
      seen.add(e.toLowerCase());
      out.push({ email: e, name, source });
    };
    for (const c of school.contacts) add(c.value, c.label?.trim() || school.name, 'SCHOOL');
    for (const t of school.teachers) add(t.teacher.email, personName(t.teacher), t.role === 'PRIMARY' ? 'MAIN_TEACHER' : 'TEACHER');
    if (reg) {
      add(reg.coordinatorEmail, `${reg.coordinatorFirstName} ${reg.coordinatorLastName}`.trim(), 'COORDINATOR');
      add(reg.contactEmail, `${reg.contactFirstName} ${reg.contactLastName}`.trim(), 'CONTACT');
      add(reg.headTeacherEmail, `${reg.headTeacherFirstName} ${reg.headTeacherLastName}`.trim(), 'HEAD_TEACHER');
    }
    return { school: { id: school.id, name: school.name, code: school.code, district: school.district }, addresses: out };
  }

  async people(q: string) {
    const s = q.trim();
    if (s.length < 2) return { data: [] };
    const rows = await this.prisma.user.findMany({
      where: {
        role: { notIn: ['STUDENT', 'SUPER_ADMIN'] }, isActive: true,
        OR: [{ firstName: { contains: s, ...ins } }, { lastName: { contains: s, ...ins } }, { username: { contains: s, ...ins } }, { email: { contains: s, ...ins } }],
      },
      select: { id: true, firstName: true, lastName: true, email: true, role: true, school: { select: { name: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 20,
    });
    return { data: rows.filter((u) => isEmailAddress(u.email)).map((u) => ({ id: u.id, name: personName(u), role: u.role, email: u.email, school: u.school?.name ?? null })) };
  }

  /** An extra document for one sending; only its uploader can attach it (and only within a day, before the clean-up). */
  async uploadExtra(file: Express.Multer.File | undefined, caller: CallerCtx) {
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_FILE', 'Choose a document to attach.');
    const f = await this.storage.store(file, 'EMAIL_ATTACHMENT', caller.id);
    return { id: f.id, name: f.originalName, mimeType: f.mimeType, size: f.size };
  }

  // ── Sending (emails.sendPredefined) ────────────────────────────────────────────────────────────────────────────

  async send(
    id: string,
    dto: { idempotencyKey: string; recipients: Array<{ email: string; name?: string; schoolId?: string }>; extraAttachmentIds?: string[] },
    caller: CallerCtx,
  ) {
    const existing = await this.prisma.emailJob.findUnique({ where: { idempotencyKey: dto.idempotencyKey }, select: { id: true, createdById: true } });
    if (existing) {
      if (existing.createdById !== caller.id) throw new AppError(HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED', 'Start the sending again.');
      return { ...(await this.sending(existing.id)), alreadyExisted: true };
    }
    const email = await this.prisma.predefinedEmail.findFirst({
      where: { id, isActive: true }, select: { id: true, name: true, subject: true, body: true, attachments: { orderBy: { sortOrder: 'asc' }, select: { fileId: true } } },
    });
    if (!email) throw new NotFoundException('This e-mail is not available.');

    const errors: Record<string, string> = {};
    const list = dto.recipients ?? [];
    if (list.length === 0) errors.recipients = 'Choose at least one address.';
    list.forEach((r, i) => { if (!isEmailAddress((r.email ?? '').trim())) errors[`recipients[${i}].email`] = `"${String(r.email ?? '').slice(0, 80)}" is not an e-mail address.`; });
    const unique = new Map<string, string>();
    for (const r of list) { const e = (r.email ?? '').trim(); if (isEmailAddress(e) && !unique.has(e.toLowerCase())) unique.set(e.toLowerCase(), e); }
    if (unique.size > MAX_RECIPIENTS) errors.recipients = `At most ${MAX_RECIPIENTS} addresses at a time. Send in several parts.`;
    const extraIds = [...new Set(dto.extraAttachmentIds ?? [])];
    if (extraIds.length > MAX_EXTRA) errors.extraAttachmentIds = `At most ${MAX_EXTRA} extra documents.`;
    if (Object.keys(errors).length) throw fieldErrors(errors);

    const extras = extraIds.length ? await this.prisma.fileObject.findMany({
      where: { id: { in: extraIds }, purpose: 'EMAIL_ATTACHMENT', uploadedById: caller.id }, select: { id: true },
    }) : [];
    if (extras.length !== extraIds.length) throw fieldErrors({ extraAttachmentIds: 'A document is no longer available. Upload it again.' });

    const rendered = await this.preview(email.subject, email.body);
    const fileIds = [...new Set([...email.attachments.map((a) => a.fileId), ...extraIds])];
    const schools = new Set(list.map((r) => r.schoolId).filter(Boolean)).size;
    let jobId: string;
    try {
      jobId = await this.prisma.$transaction(async (tx) => {
        const job = await tx.emailJob.create({
          data: {
            idempotencyKey: dto.idempotencyKey, subject: rendered.subject, body: rendered.text, html: rendered.html, predefinedEmailId: email.id,
            status: 'PENDING', totalRecipients: unique.size, createdById: caller.id,
            attachments: { create: fileIds.map((fileId, i) => ({ fileId, sortOrder: i })) },
          },
          select: { id: true },
        });
        const addresses = [...unique.values()];
        for (let i = 0; i < addresses.length; i += CHUNK) {
          await tx.emailDelivery.createMany({ data: addresses.slice(i, i + CHUNK).map((recipientEmail) => ({ jobId: job.id, recipientEmail })) });
        }
        await this.audit.log({
          actorId: caller.id, actorRole: caller.role, action: 'PREDEFINED_EMAIL_SENT', entity: 'EmailJob', entityId: job.id,
          metadata: { predefinedEmailId: email.id, name: email.name, recipients: unique.size, schools, attachments: fileIds.length },
        }, tx);
        return job.id;
      }, { timeout: 60_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const raced = await this.prisma.emailJob.findUnique({ where: { idempotencyKey: dto.idempotencyKey }, select: { id: true } });
        if (raced) return { ...(await this.sending(raced.id)), alreadyExisted: true };
      }
      throw e;
    }
    return { ...(await this.sending(jobId)), alreadyExisted: false };
  }

  private static sendingOut(j: Prisma.EmailJobGetPayload<{ select: typeof JOB_SELECT }>) {
    return {
      id: j.id, emailName: j.predefinedEmail?.name ?? null, subject: j.subject, status: j.status,
      total: j.totalRecipients, sent: j.sentCount, failed: j.failedCount,
      attachments: j.attachments.map((a) => a.file.originalName), createdAt: j.createdAt, completedAt: j.completedAt,
      sentBy: j.createdBy ? personName(j.createdBy) : null,
    };
  }

  private async sending(id: string) {
    const j = await this.prisma.emailJob.findUnique({ where: { id }, select: JOB_SELECT });
    if (!j) throw new NotFoundException('This sending does not exist.');
    return PredefinedEmailsService.sendingOut(j);
  }

  /** Sendings of predefined e-mails: the caller's own; Administrators (email.bulkSend) everyone's. */
  private sendingsWhere(viewer: AuthUser): Prisma.EmailJobWhereInput {
    return { predefinedEmailId: { not: null }, ...(!this.permissions.has(viewer, 'email.bulkSend') && { createdById: viewer.id }) };
  }

  async sendings(viewer: AuthUser, q: { page?: number; limit?: number }) {
    const page = Math.max(1, Number(q.page) || 1), limit = Math.min(50, Math.max(1, Number(q.limit) || 20));
    const where = this.sendingsWhere(viewer);
    const [total, rows] = await Promise.all([
      this.prisma.emailJob.count({ where }),
      this.prisma.emailJob.findMany({ where, select: JOB_SELECT, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    ]);
    return { data: rows.map(PredefinedEmailsService.sendingOut), meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  async sendingDetail(id: string, viewer: AuthUser) {
    const j = await this.prisma.emailJob.findFirst({ where: { id, ...this.sendingsWhere(viewer) }, select: JOB_SELECT });
    if (!j) throw new NotFoundException('This sending does not exist.');
    const deliveries = await this.prisma.emailDelivery.findMany({
      where: { jobId: id }, orderBy: { recipientEmail: 'asc' }, select: { recipientEmail: true, status: true, errorMessage: true, attemptedAt: true },
    });
    return {
      ...PredefinedEmailsService.sendingOut(j),
      deliveries: deliveries.map((d) => ({
        email: d.recipientEmail, name: null, status: d.status,
        error: d.status === 'FAILED' ? (d.errorMessage ?? 'Not delivered.') : null, sentAt: d.status === 'SENT' ? d.attemptedAt : null,
      })),
    };
  }
}
