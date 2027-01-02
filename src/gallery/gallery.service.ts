/**
 * The Gallery (owner 2027-01-02: "add a Gallery page", "admins upload them", its own item in the home menu): photos of
 * ROF camps, Olympiad rounds and workshops, each with a title, a year, a place and a caption. Administrators add, change,
 * order and remove them (settings.manage); everyone sees them on the public Gallery page, by year, newest first.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import type { CallerCtx } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { StorageService } from '../common/storage/storage.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateGalleryPhotoDto, UpdateGalleryPhotoDto } from './gallery.dto.js';

/** Public photos are the same for everyone: cached by browsers for a day (a new upload has a new id). */
const PHOTO_CACHE_CONTROL = 'public, max-age=86400';
/** At most this many photos in the Gallery. */
export const MAX_GALLERY_PHOTOS = 500;

const PHOTO_SELECT = { id: true, title: true, year: true, place: true, caption: true, sortOrder: true, createdAt: true, updatedAt: true } as const;
type PhotoRow = { id: string; title: string; year: number; place: string | null; caption: string | null; sortOrder: number; createdAt: Date; updatedAt: Date };

/** A photo as the pages see it, with the address of its image (no sign-in). */
export const photoView = (p: PhotoRow) => ({ ...p, url: `/api/v1/public/gallery/${p.id}/photo` });

/** The photos grouped by year, newest year first; within a year by their order, then newest first. */
export function byYear<T extends { year: number }>(photos: readonly T[]): Array<{ year: number; photos: T[] }> {
  const years = new Map<number, T[]>();
  for (const p of photos) years.set(p.year, [...(years.get(p.year) ?? []), p]);
  return [...years.entries()].sort((a, b) => b[0] - a[0]).map(([year, list]) => ({ year, photos: list }));
}

const clean = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

@Injectable()
export class GalleryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  private list() {
    return this.prisma.galleryPhoto.findMany({ select: PHOTO_SELECT, orderBy: [{ year: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'desc' }] });
  }

  /** The public Gallery: every photo, by year. */
  async publicGallery() {
    const photos = (await this.list()).map((p) => {
      const v = photoView(p);
      return { id: v.id, title: v.title, year: v.year, place: v.place, caption: v.caption, url: v.url };
    });
    return { years: byYear(photos), total: photos.length };
  }

  /** Administrators: every photo (with order and dates), by year. */
  async adminGallery() {
    const photos = (await this.list()).map(photoView);
    return { years: byYear(photos), total: photos.length, max: MAX_GALLERY_PHOTOS };
  }

  async add(file: Express.Multer.File | undefined, dto: CreateGalleryPhotoDto, caller: CallerCtx) {
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_FILE', 'Choose a photo (JPEG, PNG or WebP).');
    if ((await this.prisma.galleryPhoto.count()) >= MAX_GALLERY_PHOTOS) {
      throw new AppError(HttpStatus.CONFLICT, 'GALLERY_FULL', `The Gallery holds at most ${MAX_GALLERY_PHOTOS} photos. Remove some old photos first.`);
    }
    const stored = await this.storage.store(file, 'GALLERY_PHOTO', caller.id);
    const photo = await this.prisma.$transaction(async (tx) => {
      const created = await tx.galleryPhoto.create({
        data: { fileId: stored.id, title: dto.title.trim(), year: dto.year, place: clean(dto.place), caption: clean(dto.caption), sortOrder: dto.sortOrder ?? 0, createdById: caller.id },
        select: PHOTO_SELECT,
      });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'GALLERY_PHOTO_ADDED', entity: 'GalleryPhoto', entityId: created.id, metadata: { title: created.title, year: created.year, size: stored.size } }, tx);
      return created;
    });
    return photoView(photo);
  }

  async update(id: string, dto: UpdateGalleryPhotoDto, caller: CallerCtx) {
    const before = await this.prisma.galleryPhoto.findUnique({ where: { id }, select: { id: true } });
    if (!before) throw new NotFoundException('This photo was not found. Reload the page.');
    const photo = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.galleryPhoto.update({
        where: { id },
        data: {
          ...(dto.title !== undefined && { title: dto.title.trim() }),
          ...(dto.year !== undefined && { year: dto.year }),
          ...(dto.place !== undefined && { place: clean(dto.place) }),
          ...(dto.caption !== undefined && { caption: clean(dto.caption) }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        },
        select: PHOTO_SELECT,
      });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'GALLERY_PHOTO_UPDATED', entity: 'GalleryPhoto', entityId: id, metadata: { fields: Object.keys(dto) } }, tx);
      return updated;
    });
    return photoView(photo);
  }

  /** Remove a photo: the Gallery no longer shows it; its file is cleaned up with the other unused files. */
  async remove(id: string, caller: CallerCtx) {
    const photo = await this.prisma.galleryPhoto.findUnique({ where: { id }, select: { id: true, title: true, year: true } });
    if (!photo) throw new NotFoundException('This photo was not found. Reload the page.');
    await this.prisma.$transaction(async (tx) => {
      await tx.galleryPhoto.delete({ where: { id } });
      await this.audit.log({ actorId: caller.id, actorRole: caller.role, action: 'GALLERY_PHOTO_REMOVED', entity: 'GalleryPhoto', entityId: id, metadata: { title: photo.title, year: photo.year } }, tx);
    });
    return { removed: true };
  }

  /** A photo's image (no sign-in). */
  async sendPhoto(id: string, res: Response) {
    const photo = await this.prisma.galleryPhoto.findUnique({
      where: { id }, select: { file: { select: { storageKey: true, mimeType: true, originalName: true, size: true } } },
    });
    if (!photo) throw new NotFoundException('No such photo.');
    await this.storage.send(res, photo.file, { cacheControl: PHOTO_CACHE_CONTROL });
  }
}
