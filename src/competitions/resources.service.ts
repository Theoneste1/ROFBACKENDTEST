/**
 * Competition resources (owner 2026-12-08): model questions, past papers and other material by category (Primary
 * School, Juniors, Seniors — independent of grades and Divisions), subject and year; a question paper and an optional
 * marking guide.
 *
 *  - Viewers (competitions.resources.view, every role) see and download PUBLISHED resources' CURRENT files only;
 *    anything else (a draft, an archived resource, an earlier file) is 404.
 *  - Managers (competitions.resources.manage) create, edit, replace files, publish, unpublish, archive, restore and
 *    preview any status. A replaced or removed file is kept as a CompetitionResourceFileVersion (never deleted; the
 *    nightly orphan cleanup skips it). Every change is audited (no personal data).
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError, invalidState } from '../common/errors/app-error.js';
import { paginated } from '../common/pagination.js';
import { StorageService } from '../common/storage/storage.service.js';
import type {
  CompetitionCategory, CompetitionResourceLanguage, CompetitionResourceStatus, CompetitionResourceType, CompetitionSubject, FileObject, Prisma,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { fieldErrors } from './registrations.service.js';

export type FileKind = 'QUESTION_PAPER' | 'MARKING_GUIDE';

export interface ResourceFilters {
  category?: CompetitionCategory; subject?: CompetitionSubject; type?: CompetitionResourceType; academicYear?: number;
  language?: CompetitionResourceLanguage; editionId?: string; q?: string; status?: CompetitionResourceStatus; page?: number; limit?: number;
}
export interface ResourceInput {
  title?: string; description?: string; category?: CompetitionCategory; subject?: CompetitionSubject; type?: CompetitionResourceType;
  academicYear?: number; editionId?: string | null; status?: 'DRAFT' | 'PUBLISHED'; language?: CompetitionResourceLanguage;
}

const FILE_SELECT = { id: true, originalName: true, size: true, mimeType: true, createdAt: true, storageKey: true } as const;
const INCLUDE = {
  questionPaper: { select: FILE_SELECT },
  markingGuide: { select: FILE_SELECT },
  edition: { select: { id: true, year: true, name: true } },
} as const;
type FileRow = Pick<FileObject, 'id' | 'originalName' | 'size' | 'mimeType' | 'createdAt' | 'storageKey'>;

const fileInfo = (f: FileRow | null) => (f ? { name: f.originalName, size: f.size, mimeType: f.mimeType, uploadedAt: f.createdAt } : null);
const notFound = () => new AppError(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', 'This resource does not exist or is not available.');

@Injectable()
export class CompetitionResourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  private where(f: ResourceFilters, publishedOnly: boolean): Prisma.CompetitionResourceWhereInput {
    const words = (f.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
    return {
      ...(publishedOnly ? { status: 'PUBLISHED' as const } : f.status ? { status: f.status } : {}),
      ...(f.category && { category: f.category }), ...(f.subject && { subject: f.subject }), ...(f.type && { type: f.type }), ...(f.language && { language: f.language }),
      ...(f.academicYear && { academicYear: f.academicYear }), ...(f.editionId && { editionId: f.editionId }),
      ...(words.length && { AND: words.map((w) => ({ OR: [{ title: { contains: w, mode: 'insensitive' as const } }, { description: { contains: w, mode: 'insensitive' as const } }] })) }),
    };
  }

  private async list(f: ResourceFilters, publishedOnly: boolean) {
    const page = f.page ?? 1, limit = Math.min(f.limit ?? 20, 100);
    const where = this.where(f, publishedOnly);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.competitionResource.findMany({
        where, include: INCLUDE, orderBy: [{ academicYear: 'desc' }, { title: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
      }),
      this.prisma.competitionResource.count({ where }),
    ]);
    const names = await this.names(rows.flatMap((r) => [r.createdById, r.updatedById]));
    return paginated(rows.map((r) => this.out(r, names)), total, page, limit);
  }

  viewerList(f: ResourceFilters) { return this.list(f, true); }

  /**
   * Anyone, without signing in (owner 2026-12-08): the same PUBLISHED resources as viewerList, without who created
   * or updated them (no staff names or ids) and without the status fields (always published here).
   */
  async publicList(f: ResourceFilters) {
    const page = await this.list(f, true);
    return {
      ...page,
      data: page.data.map((r) => ({
        id: r.id, title: r.title, description: r.description, category: r.category, subject: r.subject, type: r.type, language: r.language,
        academicYear: r.academicYear, edition: r.edition, questionPaper: r.questionPaper, markingGuide: r.markingGuide,
        publishedAt: r.publishedAt, updatedAt: r.updatedAt,
      })),
    };
  }
  adminList(f: ResourceFilters) { return this.list(f, false); }

  /** The years, subjects and types that have PUBLISHED resources (in a category). */
  async filters(category?: CompetitionCategory) {
    const rows = await this.prisma.competitionResource.findMany({
      where: { status: 'PUBLISHED', ...(category && { category }) }, select: { academicYear: true, subject: true, type: true, language: true }, distinct: ['academicYear', 'subject', 'type', 'language'],
    });
    const SUBJECTS: CompetitionSubject[] = ['MATHEMATICS', 'PHYSICS', 'COMPUTING'];
    const TYPES: CompetitionResourceType[] = ['MODEL_QUESTIONS', 'PAST_PAPER', 'OTHER'];
    const LANGUAGES: CompetitionResourceLanguage[] = ['ENGLISH', 'KINYARWANDA'];
    return {
      years: [...new Set(rows.map((r) => r.academicYear))].sort((a, b) => b - a),
      subjects: SUBJECTS.filter((s) => rows.some((r) => r.subject === s)),
      types: TYPES.filter((t) => rows.some((r) => r.type === t)),
      // Owner 2026-12-09: the languages that have published resources (the libraries open on English).
      languages: LANGUAGES.filter((l) => rows.some((r) => r.language === l)),
    };
  }

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((i): i is string => !!i))];
    const users = unique.length ? await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, firstName: true, lastName: true } }) : [];
    return new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
  }

  private out(r: Prisma.CompetitionResourceGetPayload<{ include: typeof INCLUDE }>, names: Map<string, string>) {
    return {
      id: r.id, title: r.title, description: r.description, category: r.category, subject: r.subject, type: r.type, language: r.language,
      academicYear: r.academicYear, edition: r.edition, status: r.status,
      questionPaper: fileInfo(r.questionPaper), markingGuide: fileInfo(r.markingGuide),
      createdBy: { id: r.createdById, name: names.get(r.createdById) ?? null },
      updatedBy: r.updatedById ? { id: r.updatedById, name: names.get(r.updatedById) ?? null } : null,
      publishedAt: r.publishedAt, archivedAt: r.archivedAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  private async load(id: string) {
    const r = await this.prisma.competitionResource.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw notFound();
    return r;
  }

  /** A resource with its stored earlier files (managers). */
  async get(id: string) {
    const r = await this.load(id);
    const versions = await this.prisma.competitionResourceFileVersion.findMany({
      where: { resourceId: id }, include: { file: { select: FILE_SELECT } }, orderBy: [{ replacedAt: 'desc' }, { id: 'asc' }],
    });
    const names = await this.names([r.createdById, r.updatedById, ...versions.map((v) => v.replacedById)]);
    return {
      ...this.out(r, names),
      versions: versions.map((v) => ({
        id: v.id, kind: v.kind, file: fileInfo(v.file), replacedAt: v.replacedAt,
        replacedBy: v.replacedById ? { id: v.replacedById, name: names.get(v.replacedById) ?? null } : null,
      })),
    };
  }

  /** academicYear 2000..next year; with an edition, the edition's year (422 YEAR_EDITION_MISMATCH). */
  private async checkYear(academicYear: number, editionId: string | null) {
    const max = new Date().getUTCFullYear() + 1;
    if (!Number.isInteger(academicYear) || academicYear < 2000 || academicYear > max) {
      throw fieldErrors({ academicYear: `Enter a year from 2000 to ${max}.` });
    }
    if (!editionId) return;
    const e = await this.prisma.competitionEdition.findUnique({ where: { id: editionId }, select: { year: true } });
    if (!e) throw fieldErrors({ editionId: 'This competition edition does not exist.' });
    if (e.year !== academicYear) {
      throw fieldErrors({ academicYear: `The year must be the edition's year (${e.year}).` }, 'YEAR_EDITION_MISMATCH', `The year must be the edition's year (${e.year}).`);
    }
  }

  async create(dto: Required<Pick<ResourceInput, 'title' | 'category' | 'subject' | 'type' | 'academicYear'>> & ResourceInput,
    files: { questionPaper?: Express.Multer.File; markingGuide?: Express.Multer.File }, actor: AuthUser) {
    if (!files.questionPaper) throw fieldErrors({ questionPaper: 'Choose the question paper file.' }, 'QUESTION_PAPER_REQUIRED', 'Choose the question paper file.');
    await this.checkYear(dto.academicYear, dto.editionId ?? null);
    // Stored first (type and size checked from the bytes); a file whose resource is not created is an orphan, removed later.
    const paper = await this.storage.store(files.questionPaper, 'COMPETITION_RESOURCE', actor.id);
    const guide = files.markingGuide ? await this.storage.store(files.markingGuide, 'COMPETITION_RESOURCE', actor.id) : null;
    const publish = dto.status === 'PUBLISHED';
    const id = await this.prisma.$transaction(async (tx) => {
      const r = await tx.competitionResource.create({
        data: {
          title: dto.title.trim(), description: (dto.description ?? '').trim(), category: dto.category, subject: dto.subject, type: dto.type, language: dto.language ?? 'ENGLISH',
          academicYear: dto.academicYear, editionId: dto.editionId ?? null, status: publish ? 'PUBLISHED' : 'DRAFT',
          publishedAt: publish ? new Date() : null, questionPaperId: paper.id, markingGuideId: guide?.id ?? null, createdById: actor.id,
        },
        select: { id: true },
      });
      await this.log(tx, actor, 'COMPETITION_RESOURCE_CREATED', r.id, { status: publish ? 'PUBLISHED' : 'DRAFT', markingGuide: !!guide });
      if (publish) await this.log(tx, actor, 'COMPETITION_RESOURCE_PUBLISHED', r.id, {});
      return r.id;
    });
    return this.get(id);
  }

  async update(id: string, dto: ResourceInput, actor: AuthUser) {
    const r = await this.load(id);
    const academicYear = dto.academicYear ?? r.academicYear;
    const editionId = dto.editionId !== undefined ? dto.editionId : r.editionId;
    if (dto.academicYear !== undefined || dto.editionId !== undefined) await this.checkYear(academicYear, editionId);
    const data = {
      ...(dto.title !== undefined && { title: dto.title.trim() }), ...(dto.description !== undefined && { description: dto.description.trim() }),
      ...(dto.category !== undefined && { category: dto.category }), ...(dto.subject !== undefined && { subject: dto.subject }),
      ...(dto.type !== undefined && { type: dto.type }), ...(dto.language !== undefined && { language: dto.language }), ...(dto.academicYear !== undefined && { academicYear }),
      ...(dto.editionId !== undefined && { editionId }),
    };
    const fields = Object.keys(data).filter((k) => (r as Record<string, unknown>)[k] !== (data as Record<string, unknown>)[k]);
    if (!fields.length) throw new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGES', 'Nothing was changed: the values are the same as before.');
    await this.prisma.$transaction(async (tx) => {
      await tx.competitionResource.update({ where: { id }, data: { ...data, updatedById: actor.id } });
      await this.log(tx, actor, 'COMPETITION_RESOURCE_UPDATED', id, { fields });
    });
    return this.get(id);
  }

  /** Replace the question paper or the marking guide (set one when there is none); the old file becomes a version. */
  async replaceFile(id: string, kind: FileKind, file: Express.Multer.File | undefined, actor: AuthUser) {
    if (!file) throw fieldErrors({ file: 'Choose a file.' }, 'FILE_REQUIRED', 'Choose a file.');
    const r = await this.load(id);
    const stored = await this.storage.store(file, 'COMPETITION_RESOURCE', actor.id);
    const old = kind === 'QUESTION_PAPER' ? r.questionPaperId : r.markingGuideId;
    const field = kind === 'QUESTION_PAPER' ? 'questionPaperId' : 'markingGuideId';
    await this.prisma.$transaction(async (tx) => {
      // Compare-and-set: a concurrent replacement must not drop the file it replaced from the history.
      const done = await tx.competitionResource.updateMany({ where: { id, [field]: old }, data: { [field]: stored.id, updatedById: actor.id } });
      if (done.count !== 1) throw invalidState('The file was changed by someone else. Refresh and try again.');
      if (old) await tx.competitionResourceFileVersion.create({ data: { resourceId: id, kind, fileId: old, replacedById: actor.id } });
      await this.log(tx, actor, 'COMPETITION_RESOURCE_FILE_REPLACED', id, { kind, replaced: !!old });
    });
    return this.get(id);
  }

  async removeMarkingGuide(id: string, actor: AuthUser) {
    const r = await this.load(id);
    if (!r.markingGuideId) throw new AppError(HttpStatus.NOT_FOUND, 'MARKING_GUIDE_NOT_FOUND', 'This resource has no marking guide.');
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.competitionResource.updateMany({ where: { id, markingGuideId: r.markingGuideId }, data: { markingGuideId: null, updatedById: actor.id } });
      if (done.count !== 1) throw invalidState('The marking guide was changed by someone else. Refresh and try again.');
      await tx.competitionResourceFileVersion.create({ data: { resourceId: id, kind: 'MARKING_GUIDE', fileId: r.markingGuideId!, replacedById: actor.id } });
      await this.log(tx, actor, 'COMPETITION_RESOURCE_MARKING_GUIDE_REMOVED', id, {});
    });
    return this.get(id);
  }

  /** publish (DRAFT → PUBLISHED), unpublish (PUBLISHED → DRAFT), archive (DRAFT / PUBLISHED → ARCHIVED), restore (ARCHIVED → DRAFT). */
  async transition(id: string, action: 'publish' | 'unpublish' | 'archive' | 'restore', actor: AuthUser) {
    const r = await this.load(id);
    const rules = {
      publish:   { from: ['DRAFT'], to: 'PUBLISHED', audit: 'COMPETITION_RESOURCE_PUBLISHED' },
      unpublish: { from: ['PUBLISHED'], to: 'DRAFT', audit: 'COMPETITION_RESOURCE_UNPUBLISHED' },
      archive:   { from: ['DRAFT', 'PUBLISHED'], to: 'ARCHIVED', audit: 'COMPETITION_RESOURCE_ARCHIVED' },
      restore:   { from: ['ARCHIVED'], to: 'DRAFT', audit: 'COMPETITION_RESOURCE_RESTORED' },
    } as const;
    const rule = rules[action];
    if (!(rule.from as readonly string[]).includes(r.status)) {
      throw invalidState(`A ${r.status.toLowerCase()} resource cannot be ${action === 'publish' ? 'published' : `${action}d`}.`, { currentStatus: r.status });
    }
    if (rule.to === 'PUBLISHED' && !r.questionPaperId) {
      throw new AppError(HttpStatus.CONFLICT, 'QUESTION_PAPER_REQUIRED', 'Add the question paper before publishing.');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.competitionResource.updateMany({
        where: { id, status: r.status },
        data: {
          status: rule.to, updatedById: actor.id,
          ...(rule.to === 'PUBLISHED' && { publishedAt: now }), ...(rule.to === 'ARCHIVED' && { archivedAt: now }),
          ...(action === 'restore' && { archivedAt: null }),
        },
      });
      if (done.count !== 1) throw invalidState('The resource was changed by someone else. Refresh and try again.');
      await this.log(tx, actor, rule.audit, id, { fromStatus: r.status, toStatus: rule.to });
    });
    return this.get(id);
  }

  /** A viewer's download: PUBLISHED resources' current files only; anything else is 404. */
  async viewerFile(id: string, kind: FileKind, res: Response) {
    const r = await this.prisma.competitionResource.findFirst({ where: { id, status: 'PUBLISHED' }, include: INCLUDE });
    if (!r) throw notFound();
    await this.send(res, kind === 'QUESTION_PAPER' ? r.questionPaper : r.markingGuide);
  }

  /** A manager's preview of a current file, whatever the status. */
  async adminFile(id: string, kind: FileKind, res: Response) {
    const r = await this.load(id);
    await this.send(res, kind === 'QUESTION_PAPER' ? r.questionPaper : r.markingGuide);
  }

  /** A manager's download of a stored earlier file. */
  async versionFile(id: string, versionId: string, res: Response) {
    const v = await this.prisma.competitionResourceFileVersion.findFirst({ where: { id: versionId, resourceId: id }, include: { file: { select: FILE_SELECT } } });
    if (!v) throw new AppError(HttpStatus.NOT_FOUND, 'VERSION_NOT_FOUND', 'This earlier file does not exist.');
    await this.send(res, v.file);
  }

  private async send(res: Response, f: FileRow | null) {
    if (!f) throw new AppError(HttpStatus.NOT_FOUND, 'FILE_NOT_FOUND', 'This resource has no such file.');
    await this.storage.send(res, { storageKey: f.storageKey, mimeType: f.mimeType, originalName: f.originalName, size: f.size }, { download: true });
  }

  private log(tx: Prisma.TransactionClient, actor: AuthUser, action: string, id: string, metadata: Record<string, unknown>) {
    return this.audit.log({ actorId: actor.id, actorRole: actor.role, action, entity: 'CompetitionResource', entityId: id, metadata }, tx);
  }
}
