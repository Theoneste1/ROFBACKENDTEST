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
import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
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
import { NOT_ARCHIVED } from '../users/not-archived.js';

/** A custom-group member shown and counted: an outside address, or an account that is not archived (owner 2026-12-23). */
const VISIBLE_MEMBER = { OR: [{ userId: null }, { user: NOT_ARCHIVED }] } satisfies Prisma.EmailGroupMemberWhereInput;

export const SEND_PERMISSION = 'emails.sendPredefined';
/** Owner 2026-12-09: adding whole groups (Administrators by default; given one person at a time). */
export const GROUPS_PERMISSION = 'emails.sendToGroups';
type AccessPermission = typeof SEND_PERMISSION | typeof GROUPS_PERMISSION;

/** The groups an e-mail can go to (owner 2026-12-09). */
export const GROUPS = [
  { key: 'ALL_PEOPLE', label: 'Everyone in the LMS' },
  { key: 'STUDENTS', label: 'All students' },
  { key: 'STUDENTS_JUNIOR', label: 'Junior students' },
  { key: 'STUDENTS_MIDDLE', label: 'Middle students' },
  { key: 'STUDENTS_SENIOR', label: 'Senior students' },
  { key: 'TEACHERS', label: 'All teachers' },
  { key: 'COACHES', label: 'All coaches' },
  { key: 'HEAD_COACHES', label: 'All Head Coaches' },
  { key: 'ROF_STAFF', label: 'All ROF Staff' },
  { key: 'ADMINISTRATORS', label: 'All Administrators' },
  { key: 'REGISTERED_SCHOOLS', label: 'Registered schools (competition)' },
  { key: 'ALL_SCHOOLS', label: 'All schools in the directory' },
  { key: 'SUBSCRIBERS', label: 'News subscribers' },
] as const;
export type GroupKey = (typeof GROUPS)[number]['key'];
export const GROUP_KEYS = GROUPS.map((g) => g.key) as readonly GroupKey[];
type GroupAddress = { email: string; name: string | null; source: GroupKey; subscriberId?: string };
const MAX_ATTACHMENTS = 10;
/** Owner 2026-12-09: one signature for every predefined e-mail, set by Administrators (a system setting row). */
const SIGNATURE_KEY = 'predefinedEmails.signature';
const SIGNATURE_MAX = 1000;
const MAX_EXTRA = 5;
/** Owner 2026-12-09: groups can be large (every school in the directory); the outbox sends them gradually. */
const MAX_RECIPIENTS = 10_000;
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

  /** `signature`: undefined = the saved one; a string = this one (the signature editor's live preview). */
  async preview(subject: string, body: string, signature?: string | null) {
    const brand = await loadEmailBrand(this.settings, this.config);
    const sig = signature === undefined ? (await this.signature()).signature : signature;
    return renderPredefinedEmail(subject.trim(), body, { organization: brand.organization, appUrl: brand.appUrl, contactEmail: brand.contactEmail }, sig);
  }

  // ── The signature (owner 2026-12-09: one for all predefined e-mails; email.bulkSend) ───────────────────────────

  async signature() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: SIGNATURE_KEY }, select: { value: true, updatedAt: true, updatedBy: { select: { firstName: true, lastName: true } } } });
    const value = typeof row?.value === 'string' ? row.value : '';
    return { signature: value, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ? personName(row.updatedBy) : null };
  }

  async setSignature(signature: string, caller: CallerCtx) {
    const value = (signature ?? '').replace(/\r\n?/g, '\n').trim();
    if (value.length > SIGNATURE_MAX) throw fieldErrors({ signature: `Use at most ${SIGNATURE_MAX} characters.` });
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({ where: { key: SIGNATURE_KEY }, create: { key: SIGNATURE_KEY, value, updatedById: caller.id }, update: { value, updatedById: caller.id } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'PREDEFINED_EMAIL_SIGNATURE_UPDATED', entity: 'SystemSetting', entityId: null,
        metadata: { key: SIGNATURE_KEY, length: value.length, cleared: value.length === 0 },
      }, tx);
    });
    return this.signature();
  }

  // ── Who may send (email.bulkSend) ──────────────────────────────────────────────────────────────────────────────

  async senders(permission: AccessPermission = SEND_PERMISSION) {
    const now = new Date();
    const rows = await this.prisma.userPermissionOverride.findMany({
      where: { permission, effect: 'GRANT', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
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

  async grantSender(userId: string, reason: string, expiresAt: string | undefined, caller: CallerCtx, permission: AccessPermission = SEND_PERMISSION) {
    const what = permission === GROUPS_PERMISSION ? 'e-mail whole groups' : 'send predefined e-mails';
    const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!target) throw new NotFoundException('This account does not exist.');
    if (!(SENDER_ROLES as readonly string[]).includes(target.role)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'OVERRIDE_NOT_ALLOWED', target.role === 'ADMIN' || target.role === 'SUPER_ADMIN'
        ? `Administrators can already ${what}.`
        : `Only coaches, Head Coaches, ROF Staff and teachers can be given access to ${what}.`);
    }
    const now = new Date();
    const live = await this.prisma.userPermissionOverride.findFirst({
      where: { userId, permission, effect: 'GRANT', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true },
    });
    if (live) throw new AppError(HttpStatus.CONFLICT, 'ALREADY_A_SENDER', `This person can already ${what}.`);
    // An ordinary individual override: the override policy refuses students, Super Admins and the caller themselves.
    await this.overrides.create(userId, { permission, effect: 'GRANT', reason, ...(expiresAt && { expiresAt }) } as never, caller);
    return this.senders(permission);
  }

  async revokeSender(overrideId: string, caller: CallerCtx, permission: AccessPermission = SEND_PERMISSION) {
    const o = await this.prisma.userPermissionOverride.findFirst({ where: { id: overrideId, permission, effect: 'GRANT' }, select: { userId: true } });
    if (!o) throw new NotFoundException('This access does not exist.');
    await this.overrides.revoke(o.userId, overrideId, caller);
    return this.senders(permission);
  }

  // ── Groups (emails.sendToGroups) ───────────────────────────────────────────────────────────────────────────────

  /** Every address of a group, once each (case-insensitive), well-formed only. */
  private async groupAddresses(key: GroupKey): Promise<GroupAddress[]> {
    const accounts = async (where: Prisma.UserWhereInput) => (await this.prisma.user.findMany({
      // Never the Super Admin account (kept out of every list, as everywhere in the LMS).
      where: { isActive: true, role: { not: 'SUPER_ADMIN' }, ...where },
      select: { firstName: true, lastName: true, email: true }, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    })).map((u) => ({ email: u.email, name: personName(u) }));
    let rows: Array<{ email: string | null; name: string | null; subscriberId?: string }>;
    switch (key) {
      case 'ALL_PEOPLE': rows = await accounts({}); break;
      case 'STUDENTS': rows = await accounts({ role: 'STUDENT' }); break;
      case 'STUDENTS_JUNIOR': rows = await accounts({ role: 'STUDENT', division: { code: 'JUNIOR' } }); break;
      case 'STUDENTS_MIDDLE': rows = await accounts({ role: 'STUDENT', division: { code: 'MIDDLE' } }); break;
      case 'STUDENTS_SENIOR': rows = await accounts({ role: 'STUDENT', division: { code: 'SENIOR' } }); break;
      case 'TEACHERS': rows = await accounts({ role: 'TEACHER' }); break;
      case 'COACHES': rows = await accounts({ role: 'MENTOR' }); break;
      case 'HEAD_COACHES': rows = await accounts({ role: 'HEAD_COACH' }); break;
      case 'ROF_STAFF': rows = await accounts({ role: 'ROF_STAFF' }); break;
      case 'ADMINISTRATORS': rows = await accounts({ role: 'ADMIN' }); break;
      case 'REGISTERED_SCHOOLS': {
        const editionId = await this.currentEditionId();
        const regs = editionId ? await this.prisma.competitionRegistration.findMany({
          where: { editionId }, orderBy: { schoolName: 'asc' },
          select: {
            schoolName: true, coordinatorFirstName: true, coordinatorLastName: true, coordinatorEmail: true,
            contactFirstName: true, contactLastName: true, contactEmail: true, headTeacherFirstName: true, headTeacherLastName: true, headTeacherEmail: true,
          },
        }) : [];
        rows = regs.flatMap((r) => [
          { email: r.coordinatorEmail, name: `${r.coordinatorFirstName} ${r.coordinatorLastName} (${r.schoolName})`.trim() },
          { email: r.contactEmail, name: `${r.contactFirstName} ${r.contactLastName} (${r.schoolName})`.trim() },
          { email: r.headTeacherEmail, name: `${r.headTeacherFirstName} ${r.headTeacherLastName} (${r.schoolName})`.trim() },
        ]);
        break;
      }
      case 'ALL_SCHOOLS': {
        const schools = await this.prisma.school.findMany({
          where: { isActive: true }, orderBy: { name: 'asc' },
          select: { name: true, contacts: { where: { type: 'EMAIL', removedAt: null }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }], select: { value: true } } },
        });
        rows = schools.flatMap((s) => s.contacts.map((c) => ({ email: c.value, name: s.name })));
        break;
      }
      case 'SUBSCRIBERS':
        rows = (await this.prisma.subscriber.findMany({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, select: { id: true, email: true, fullName: true } }))
          .map((s) => ({ email: s.email, name: s.fullName ?? null, subscriberId: s.id }));
        break;
    }
    const seen = new Set<string>();
    const out: GroupAddress[] = [];
    for (const r of rows) {
      const e = r.email?.trim();
      if (!e || !isEmailAddress(e) || seen.has(e.toLowerCase())) continue;
      seen.add(e.toLowerCase());
      out.push({ email: e, name: r.name, source: key, ...(r.subscriberId && { subscriberId: r.subscriberId }) });
    }
    return out;
  }

  async groups() {
    const data: Array<{ key: string; label: string; count: number; custom?: true; description?: string | null }> = [];
    for (const g of GROUPS) data.push({ key: g.key, label: g.label, count: (await this.groupAddresses(g.key)).length });
    // Owner 2026-12-09: the Administrators' own groups, after the built-in ones.
    const custom = await this.prisma.emailGroup.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, description: true } });
    for (const c of custom) data.push({ key: `custom:${c.id}`, label: c.name, count: (await this.customAddresses(c.id)).length, custom: true, description: c.description });
    return { data };
  }

  /** A built-in group (GROUP_KEYS) or an Administrator's own one ("custom:<uuid>"). */
  async group(key: string) {
    const custom = /^custom:([0-9a-f-]{36})$/i.exec(key);
    if (custom) {
      const g = await this.prisma.emailGroup.findUnique({ where: { id: custom[1] }, select: { id: true, name: true } });
      if (!g) throw new NotFoundException('This group does not exist.');
      return { group: { key, label: g.name }, addresses: await this.customAddresses(g.id) };
    }
    const g = GROUPS.find((x) => x.key === key);
    if (!g) throw new BadRequestException('This group does not exist.');
    return { group: { key: g.key, label: g.label }, addresses: await this.groupAddresses(g.key as GroupKey) };
  }

  // ── Custom groups (owner 2026-12-09: "my own group, with the people I want"; email.bulkSend) ───────────────────

  /** A custom group's addresses: an account's CURRENT e-mail (skipped while inactive), typed addresses as typed; once each. */
  private async customAddresses(groupId: string): Promise<Array<{ email: string; name: string | null; source: string }>> {
    const rows = await this.prisma.emailGroupMember.findMany({
      where: { groupId }, orderBy: [{ name: 'asc' }, { email: 'asc' }],
      select: { email: true, name: true, user: { select: { email: true, firstName: true, lastName: true, isActive: true, role: true } } },
    });
    const seen = new Set<string>();
    const out: Array<{ email: string; name: string | null; source: string }> = [];
    for (const r of rows) {
      if (r.user && (!r.user.isActive || r.user.role === 'SUPER_ADMIN')) continue;
      const e = (r.user?.email ?? r.email).trim();
      if (!isEmailAddress(e) || seen.has(e.toLowerCase())) continue;
      seen.add(e.toLowerCase());
      out.push({ email: e, name: r.user ? personName(r.user) : r.name, source: `custom:${groupId}` });
    }
    return out;
  }

  private async customGroupOut(id: string) {
    const g = await this.prisma.emailGroup.findUnique({
      where: { id }, select: { id: true, name: true, description: true, createdAt: true, updatedAt: true, updatedById: true, _count: { select: { members: { where: VISIBLE_MEMBER } } } },
    });
    if (!g) throw new NotFoundException('This group does not exist.');
    const by = g.updatedById ? await this.prisma.user.findUnique({ where: { id: g.updatedById }, select: { firstName: true, lastName: true } }) : null;
    return { id: g.id, name: g.name, description: g.description, memberCount: g._count.members, createdAt: g.createdAt, updatedAt: g.updatedAt, updatedBy: by ? personName(by) : null };
  }

  async customGroups() {
    const rows = await this.prisma.emailGroup.findMany({ orderBy: { name: 'asc' }, select: { id: true } });
    const data = [];
    for (const r of rows) data.push(await this.customGroupOut(r.id));
    return { data };
  }

  private static groupFields(dto: { name?: string; description?: string | null }) {
    const errors: Record<string, string> = {};
    const name = dto.name?.trim();
    const description = dto.description === undefined ? undefined : (dto.description ?? '').trim() || null;
    if (dto.name !== undefined && (!name || name.length > 100)) errors.name = 'Give the group a name (up to 100 characters).';
    if (description && description.length > 500) errors.description = 'Use at most 500 characters.';
    if (Object.keys(errors).length) throw fieldErrors(errors);
    return { name, description };
  }

  private async saveGroup(id: string | null, dto: { name?: string; description?: string | null }, caller: CallerCtx) {
    const v = PredefinedEmailsService.groupFields(dto);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const data = {
          ...(v.name !== undefined && { name: v.name, nameKey: v.name.toLowerCase() }), ...(v.description !== undefined && { description: v.description }),
          updatedById: caller.id,
        };
        const g = id
          ? await tx.emailGroup.update({ where: { id }, data, select: { id: true, name: true } })
          : await tx.emailGroup.create({ data: { name: v.name!, nameKey: v.name!.toLowerCase(), description: v.description ?? null, createdById: caller.id, updatedById: caller.id }, select: { id: true, name: true } });
        await this.audit.log({
          actorId: caller.id, actorRole: caller.role, action: id ? 'EMAIL_GROUP_UPDATED' : 'EMAIL_GROUP_CREATED', entity: 'EmailGroup', entityId: g.id,
          metadata: { name: g.name },
        }, tx);
        return g.id;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(HttpStatus.CONFLICT, 'GROUP_NAME_TAKEN', 'A group with this name already exists. Choose another name.');
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') throw new NotFoundException('This group does not exist.');
      throw e;
    }
  }

  async createCustomGroup(dto: { name: string; description?: string | null }, caller: CallerCtx) {
    return this.customGroupOut(await this.saveGroup(null, dto, caller));
  }

  async updateCustomGroup(id: string, dto: { name?: string; description?: string | null }, caller: CallerCtx) {
    await this.customGroupOut(id);
    return this.customGroupOut(await this.saveGroup(id, dto, caller));
  }

  async deleteCustomGroup(id: string, caller: CallerCtx) {
    const g = await this.customGroupOut(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.emailGroup.delete({ where: { id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'EMAIL_GROUP_DELETED', entity: 'EmailGroup', entityId: id, metadata: { name: g.name, members: g.memberCount } }, tx);
    });
    return { deleted: true };
  }

  async customGroupMembers(id: string) {
    const group = await this.customGroupOut(id);
    const rows = await this.prisma.emailGroupMember.findMany({
      where: { groupId: id, ...VISIBLE_MEMBER }, orderBy: [{ name: 'asc' }, { email: 'asc' }],
      select: { id: true, email: true, name: true, userId: true, addedAt: true, addedById: true, user: { select: { email: true, firstName: true, lastName: true, role: true, isActive: true } } },
    });
    const adders = new Map((await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.addedById).filter((x): x is string => !!x))] } }, select: { id: true, firstName: true, lastName: true },
    })).map((u) => [u.id, personName(u)]));
    return {
      group,
      members: rows.map((r) => ({
        id: r.id, email: r.user?.email ?? r.email, name: r.user ? personName(r.user) : r.name, userId: r.userId, role: r.user?.role ?? null,
        addedAt: r.addedAt, addedBy: r.addedById ? adders.get(r.addedById) ?? null : null, active: r.user ? r.user.isActive && r.user.role !== 'SUPER_ADMIN' : true,
      })),
    };
  }

  async addCustomGroupMembers(id: string, members: Array<{ email?: string; name?: string; userId?: string }>, caller: CallerCtx) {
    await this.customGroupOut(id);
    const errors: Record<string, string> = {};
    if (!members.length) errors.members = 'Choose at least one person or address.';
    const userIds = [...new Set(members.map((m) => m.userId).filter((x): x is string => !!x))];
    const users = new Map((await this.prisma.user.findMany({
      where: { id: { in: userIds }, role: { not: 'SUPER_ADMIN' } }, select: { id: true, email: true, firstName: true, lastName: true },
    })).map((u) => [u.id, u]));
    const rows: Array<{ memberKey: string; email: string; name: string | null; userId: string | null }> = [];
    members.forEach((m, i) => {
      if (m.userId) {
        const u = users.get(m.userId);
        if (!u) { errors[`members[${i}].userId`] = 'This account does not exist.'; return; }
        rows.push({ memberKey: `user:${u.id}`, email: u.email, name: personName(u), userId: u.id });
        return;
      }
      const e = (m.email ?? '').trim();
      if (!isEmailAddress(e)) { errors[`members[${i}].email`] = `"${e.slice(0, 80)}" is not an e-mail address.`; return; }
      rows.push({ memberKey: e.toLowerCase(), email: e, name: m.name?.trim().slice(0, 200) || null, userId: null });
    });
    if (Object.keys(errors).length) throw fieldErrors(errors);
    // Once each, keeping the FIRST entry of a person or address (its spelling and name).
    const firsts = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!firsts.has(r.memberKey)) firsts.set(r.memberKey, r);
    const unique = [...firsts.values()];
    const added = await this.prisma.$transaction(async (tx) => {
      let count = 0;
      for (let i = 0; i < unique.length; i += CHUNK) {
        count += (await tx.emailGroupMember.createMany({
          data: unique.slice(i, i + CHUNK).map((r) => ({ groupId: id, ...r, addedById: caller.id })), skipDuplicates: true,
        })).count;
      }
      await tx.emailGroup.update({ where: { id }, data: { updatedById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'EMAIL_GROUP_MEMBERS_ADDED', entity: 'EmailGroup', entityId: id, metadata: { added: count, asked: members.length } }, tx);
      return count;
    }, { timeout: 60_000 });
    return { added, alreadyIn: unique.length - added, group: await this.customGroupOut(id) };
  }

  async removeCustomGroupMember(id: string, memberId: string, caller: CallerCtx) {
    const m = await this.prisma.emailGroupMember.findFirst({ where: { id: memberId, groupId: id }, select: { id: true } });
    if (!m) throw new NotFoundException('This person is not in the group.');
    await this.prisma.$transaction(async (tx) => {
      await tx.emailGroupMember.delete({ where: { id: memberId } });
      await tx.emailGroup.update({ where: { id }, data: { updatedById: caller.id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'EMAIL_GROUP_MEMBER_REMOVED', entity: 'EmailGroup', entityId: id, metadata: { memberId } }, tx);
    });
    return { group: await this.customGroupOut(id) };
  }

  /** Any active LMS account (students included; never the Super Admin), to add to a group. */
  async accounts(q: string) {
    const s = q.trim();
    if (s.length < 2) return { data: [] };
    const rows = await this.prisma.user.findMany({
      where: {
        role: { not: 'SUPER_ADMIN' }, isActive: true,
        OR: [{ firstName: { contains: s, ...ins } }, { lastName: { contains: s, ...ins } }, { username: { contains: s, ...ins } }, { email: { contains: s, ...ins } }],
      },
      select: { id: true, firstName: true, lastName: true, username: true, email: true, role: true, school: { select: { name: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 20,
    });
    return { data: rows.map((u) => ({ id: u.id, name: personName(u), username: u.username, role: u.role, email: u.email, school: u.school?.name ?? null })) };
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
          _count: { select: { contacts: { where: { type: 'EMAIL', removedAt: null } }, teachers: { where: { isActive: true, teacher: NOT_ARCHIVED } } } },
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
    dto: { idempotencyKey: string; recipients: Array<{ email: string; name?: string; schoolId?: string; subscriberId?: string }>; extraAttachmentIds?: string[] },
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
    const unique = new Map<string, { email: string; subscriberId?: string }>();
    for (const r of list) {
      const e = (r.email ?? '').trim();
      if (!isEmailAddress(e)) continue;
      const had = unique.get(e.toLowerCase());
      if (!had) unique.set(e.toLowerCase(), { email: e, ...(r.subscriberId && { subscriberId: r.subscriberId }) });
      else if (r.subscriberId && !had.subscriberId) had.subscriberId = r.subscriberId;
    }
    // A news subscriber's address carries their unsubscribe link: only an ACTIVE subscriber with that very address.
    const subIds = [...new Set([...unique.values()].map((u) => u.subscriberId).filter((x): x is string => !!x))];
    if (subIds.length) {
      const subs = new Map((await this.prisma.subscriber.findMany({ where: { id: { in: subIds }, status: 'ACTIVE' }, select: { id: true, email: true } }))
        .map((s) => [s.id, s.email.toLowerCase()]));
      list.forEach((r, i) => {
        if (r.subscriberId && subs.get(r.subscriberId) !== (r.email ?? '').trim().toLowerCase()) {
          errors[`recipients[${i}].subscriberId`] = 'This news subscriber is not subscribed any more, or the address does not match.';
        }
      });
    }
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
          await tx.emailDelivery.createMany({
            data: addresses.slice(i, i + CHUNK).map((a) => ({ jobId: job.id, recipientEmail: a.email, ...(a.subscriberId && { subscriberId: a.subscriberId }) })),
          });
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
