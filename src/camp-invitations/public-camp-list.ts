/**
 * The public December Camp list (owner 2026-12-22: "make it public under the competitions"): the RWANDA OLYMPIAD
 * FOUNDATION DECEMBER CAMP LIST on the public website, no sign-in. One line per SENT invitation (status PUBLISHED) of
 * the year's camps: the student's name, camp (subject), school, class (S1–S6; no Junior/Senior, owner 2026-12-22), gender, whether they confirmed, their arrival
 * and whether the signed parental form is uploaded. Never the username, e-mail, phones, guardian or notes.
 *
 * The picture follows the student's own choice (owner 2026-11-29, profile settings): shown only when the student
 * shows their picture to students (and the profile is not locked); otherwise the initials are shown.
 * The list is kept for 60 seconds (one database read a minute, whatever the traffic).
 */
import { Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Response } from 'express';

import { Public } from '../common/decorators/public.decorator.js';
import { StorageService } from '../common/storage/storage.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { canSee, effectiveSettings, SETTINGS_SELECT } from '../users/student-profiles/profile-visibility.js';
import { subjectName } from './camp-invitations.rules.js';

const CACHE_MS = 60_000;
/** Public pictures: cached by browsers for 5 minutes (a hidden or changed picture follows soon after). */
const PICTURE_CACHE_CONTROL = 'public, max-age=300';

export class PublicCampListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(2024) @Max(2100) year?: number;
}

export interface PublicCampStudent {
  id: string;
  studentName: string;
  subject: string;
  schoolName: string | null;
  gradeLevel: string | null;
  gender: 'FEMALE' | 'MALE' | null;
  response: 'PENDING' | 'ATTENDING' | 'DECLINED';
  arrivalDate: string | null;
  arrivalTime: string | null;
  arrivalPeriod: string | null;
  parentalFormUploaded: boolean;
  /** GET /public/camp-list/pictures/{id}, when the student shows their picture; otherwise null (initials). */
  pictureUrl: string | null;
}

const personName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();
const pictureShown = (u: { avatarFileId: string | null; profileSettings: Parameters<typeof effectiveSettings>[0] }) =>
  !!u.avatarFileId && canSee('student', 'picture', effectiveSettings(u.profileSettings));

@Injectable()
export class PublicCampListService {
  private cache = new Map<number, { at: number; value: { year: number; students: PublicCampStudent[]; updatedAt: string } }>();

  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  async list(yearIn?: number) {
    const year = yearIn ?? new Date().getUTCFullYear();
    const hit = this.cache.get(year);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const rows = await this.prisma.campInvitation.findMany({
      where: { status: 'PUBLISHED', camp: { year } },
      select: {
        id: true, response: true, arrivalDate: true, arrivalTime: true, arrivalPeriod: true, consentFileId: true,
        discipline: { select: { name: true } }, school: { select: { name: true } },
        student: {
          select: {
            firstName: true, lastName: true, gender: true, gradeLevel: true, avatarFileId: true,
            profileSettings: { select: SETTINGS_SELECT },
          },
        },
      },
    });
    const students: PublicCampStudent[] = rows.map((r) => ({
      id: r.id, studentName: personName(r.student), subject: subjectName(r.discipline.name), schoolName: r.school?.name ?? null,
      gradeLevel: r.student.gradeLevel, gender: r.student.gender,
      response: r.response,
      arrivalDate: r.response === 'ATTENDING' ? r.arrivalDate : null, arrivalTime: r.response === 'ATTENDING' ? r.arrivalTime : null,
      arrivalPeriod: r.response === 'ATTENDING' ? r.arrivalPeriod : null,
      parentalFormUploaded: !!r.consentFileId,
      pictureUrl: pictureShown(r.student) ? `/api/v1/public/camp-list/pictures/${r.id}?v=${r.student.avatarFileId}` : null,
    })).sort((a, b) => a.subject.localeCompare(b.subject) || a.studentName.localeCompare(b.studentName, 'en', { sensitivity: 'base' }));
    const value = { year, students, updatedAt: new Date().toISOString() };
    this.cache.set(year, { at: Date.now(), value });
    return value;
  }

  /** A listed student's picture, only when the student shows it; otherwise 404 (the page shows the initials). */
  async picture(invitationId: string, res: Response) {
    const inv = await this.prisma.campInvitation.findUnique({
      where: { id: invitationId },
      select: {
        status: true,
        student: {
          select: {
            avatarFileId: true, profileSettings: { select: SETTINGS_SELECT },
            avatarFile: { select: { storageKey: true, mimeType: true, originalName: true, size: true } },
          },
        },
      },
    });
    if (!inv || inv.status !== 'PUBLISHED' || !inv.student.avatarFile || !pictureShown(inv.student)) {
      throw new NotFoundException('No picture.');
    }
    await this.storage.send(res, inv.student.avatarFile, { cacheControl: PICTURE_CACHE_CONTROL });
  }
}

@ApiTags('Public site')
@Controller('public/camp-list')
export class PublicCampListController {
  constructor(private readonly service: PublicCampListService) {}

  /** The year's camp list (default: this year). No sign-in. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get()
  list(@Query() q: PublicCampListQueryDto) {
    return this.service.list(q.year);
  }

  /** A listed student's picture, when the student shows it. No sign-in. */
  @Public()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Get('pictures/:id')
  async picture(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    await this.service.picture(id, res);
  }
}
