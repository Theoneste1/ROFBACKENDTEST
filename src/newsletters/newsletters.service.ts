/**
 * Newsletters (owner 2026-12-10): drafts the Super Administrator writes section by section, with a live preview and
 * photos (uploaded already resized and tinted in ROF blue by the page). Sending comes later.
 *
 * Saving checks the whole newsletter (newsletter-content.ts) and refuses a save over a newer version (409
 * NEWSLETTER_CHANGED, e.g. the same draft open in two tabs). The audit log records what happened, never the text.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { StorageService } from '../common/storage/storage.service.js';
import { loadEmailBrand } from '../email/email-brand.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { checkContent, type NewsletterContent } from './newsletter-content.js';
import { newsletterText, renderNewsletter } from './newsletter-render.js';
import { template, type TemplateKey } from './newsletter-templates.js';

/** Photos one newsletter may hold (replaced photos stay until the newsletter is deleted). */
export const MAX_IMAGES = 80;

/** How the preview names its photos; the page puts in the real pictures (they need a sign-in to load). */
export const PREVIEW_IMAGE = {
  logo:    'rof-image:logo',
  builtin: (key: string) => `rof-image:builtin:${key}`,
  file:    (id: string) => `rof-image:file:${id}`,
} as const;

const SUMMARY = {
  id: true, title: true, status: true, content: true, createdAt: true, updatedAt: true,
  _count: { select: { images: true } },
} as const;

@Injectable()
export class NewslettersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  async list() {
    const rows = await this.prisma.newsletter.findMany({ select: SUMMARY, orderBy: { updatedAt: 'desc' } });
    return rows.map((r) => ({
      id: r.id, title: r.title, status: r.status, subject: (r.content as { subject?: string } | null)?.subject ?? '',
      sections: ((r.content as { sections?: unknown[] } | null)?.sections ?? []).length,
      images: r._count.images, createdAt: r.createdAt, updatedAt: r.updatedAt,
    }));
  }

  async create(dto: { title: string; template: TemplateKey }, caller: CallerCtx) {
    const content = template(dto.template);
    const r = await this.prisma.$transaction(async (tx) => {
      const n = await tx.newsletter.create({
        data: { title: dto.title.trim(), content: content as unknown as Prisma.InputJsonValue, createdById: caller.id, updatedById: caller.id },
        select: { id: true },
      });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'NEWSLETTER_CREATED', entity: 'Newsletter', entityId: n.id, metadata: { template: dto.template } }, tx);
      return n;
    });
    return this.get(r.id);
  }

  async get(id: string) {
    const r = await this.prisma.newsletter.findUnique({
      where: { id },
      select: {
        id: true, title: true, status: true, content: true, createdAt: true, updatedAt: true,
        images: { select: { fileId: true, createdAt: true, file: { select: { originalName: true, size: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('This newsletter does not exist.');
    return {
      id: r.id, title: r.title, status: r.status, content: r.content as unknown as NewsletterContent, createdAt: r.createdAt, updatedAt: r.updatedAt,
      images: r.images.map((i) => ({ id: i.fileId, name: i.file.originalName, size: i.file.size, createdAt: i.createdAt })),
    };
  }

  private async fileIds(id: string): Promise<Set<string>> {
    const rows = await this.prisma.newsletterImage.findMany({ where: { newsletterId: id }, select: { fileId: true } });
    return new Set(rows.map((r) => r.fileId));
  }

  private async exists(id: string) {
    const r = await this.prisma.newsletter.findUnique({ where: { id }, select: { id: true, updatedAt: true } });
    if (!r) throw new NotFoundException('This newsletter does not exist.');
    return r;
  }

  async update(id: string, dto: { title?: string; content: unknown; expectedUpdatedAt?: string }, caller: CallerCtx) {
    const current = await this.exists(id);
    const content = checkContent(dto.content, await this.fileIds(id));
    const data: Prisma.NewsletterUpdateManyMutationInput = { content: content as unknown as Prisma.InputJsonValue, updatedById: caller.id };
    if (dto.title !== undefined) data.title = dto.title.trim();
    await this.prisma.$transaction(async (tx) => {
      // Only over the version the page loaded (one statement, so two saves cannot both win).
      const where: Prisma.NewsletterWhereInput = dto.expectedUpdatedAt ? { id, updatedAt: new Date(dto.expectedUpdatedAt) } : { id };
      const n = await tx.newsletter.updateMany({ where, data });
      if (n.count === 0) {
        throw new AppError(HttpStatus.CONFLICT, 'NEWSLETTER_CHANGED',
          'This newsletter was saved somewhere else (another tab?) after you opened it. Reload it to see the latest version.');
      }
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'NEWSLETTER_UPDATED', entity: 'Newsletter', entityId: id,
        metadata: { sections: content.sections.length, previousUpdatedAt: current.updatedAt.toISOString() },
      }, tx);
    });
    return this.get(id);
  }

  async remove(id: string, caller: CallerCtx) {
    await this.exists(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.newsletter.delete({ where: { id } });   // its photo links go with it; the files are removed by the nightly clean-up
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'NEWSLETTER_DELETED', entity: 'Newsletter', entityId: id }, tx);
    });
    return { deleted: true };
  }

  async addImage(id: string, file: Express.Multer.File | undefined, caller: CallerCtx) {
    await this.exists(id);
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_FILE', 'Choose a photo.');
    const count = await this.prisma.newsletterImage.count({ where: { newsletterId: id } });
    if (count >= MAX_IMAGES) {
      throw new AppError(HttpStatus.CONFLICT, 'TOO_MANY_IMAGES', `A newsletter can hold at most ${MAX_IMAGES} photos.`);
    }
    const stored = await this.storage.store(file, 'NEWSLETTER_IMAGE', caller.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.newsletterImage.create({ data: { newsletterId: id, fileId: stored.id } });
      await this.audit.log({
        actorId: caller.id, actorRole: caller.role, action: 'NEWSLETTER_IMAGE_ADDED', entity: 'Newsletter', entityId: id,
        metadata: { fileId: stored.id, size: stored.size },
      }, tx);
    });
    return { id: stored.id, name: stored.originalName, size: stored.size };
  }

  async sendImage(id: string, fileId: string, res: Response) {
    const link = await this.prisma.newsletterImage.findFirst({
      where: { newsletterId: id, fileId },
      select: { file: { select: { storageKey: true, mimeType: true, originalName: true, size: true } } },
    });
    if (!link) throw new NotFoundException('This photo does not exist.');
    return this.storage.send(res, link.file, { download: false, cacheControl: 'private, max-age=3600' });
  }

  /** The e-mail as it will look, from the page's current (unsaved) sections: [placeholders] highlighted. */
  async preview(id: string, content: unknown) {
    await this.exists(id);
    const checked = checkContent(content, await this.fileIds(id));
    const brand = await loadEmailBrand(this.settings, this.config);
    const html = renderNewsletter(checked, {
      imageSrc: (ref) => (ref.kind === 'builtin' ? PREVIEW_IMAGE.builtin(ref.key) : PREVIEW_IMAGE.file(ref.id)),
      logoSrc: PREVIEW_IMAGE.logo,
      organization: brand.organization,
      contactEmail: brand.contactEmail,
      siteUrl: brand.appUrl && /^https:\/\//i.test(brand.appUrl) ? brand.appUrl.replace(/\/$/, '') : null,
      highlightPlaceholders: true,
      unsubscribeUrl: '#',
    });
    return { html, text: newsletterText(checked) };
  }
}
