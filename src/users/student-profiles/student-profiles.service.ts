/**
 * Student public profiles (owner 2026-11-29). Four sections — Profile, Academic, Achievements, History — built by ONE
 * function (build) for every viewer, so a student, the student's own preview and staff see the same data with the
 * visibility rules of profile-visibility.ts applied. Who may open a student's profile at all is the existing rule of the
 * Student Profile Overview (StudentOverviewService.mayView); anyone else gets 404 like an unknown account.
 *
 * Decisions (documented for the owner):
 *  - Discoverability only governs the student SEARCH. A profile reached by a link (leaderboard, discussions) still opens,
 *    showing only what the settings allow — the username, the programmes and the level at least.
 *  - History = officially published records only: the tests whose results ROF PUBLISHED to the student (test, programme,
 *    year — never a mark), plus milestones staff published (QUALIFICATION / PARTICIPATION achievements).
 *  - Students cannot write official records: their programme, level, school, achievements and history are read-only here;
 *    they can request a correction, which staff review.
 */
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../audit/audit.service.js';
import type { AuthUser } from '../../common/auth-user.js';
import { isAdmin, isStudent } from '../../common/access/roles.js';
import { AppError } from '../../common/errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StudentOverviewService } from '../student-overview.service.js';
import {
  PROFILE_FIELDS, SETTINGS_SELECT, VISIBILITY_COLUMN, assertProfileWhitelist, canSee, effectiveSettings,
  type EffectiveSettings, type ProfileField, type ViewerKind,
} from './profile-visibility.js';
import type {
  CreateAchievementDto, CreateCorrectionDto, ModerateProfileDto, ReviewCorrectionDto, UpdateAchievementDto, UpdateMyProfileDto,
} from './student-profile.dto.js';
import { NOT_ARCHIVED } from '../not-archived.js';

const STATUS_LABEL = 'ROF Olympiad Participant';
const HISTORY_KINDS = new Set(['QUALIFICATION', 'PARTICIPATION']);

const STUDENT_SELECT = {
  id: true, role: true, username: true, firstName: true, lastName: true, avatarUrl: true, accountStatus: true, divisionId: true,
  olympiadInterests: true,
  school: { select: { name: true, district: true } },
  division: { select: { code: true, name: true } },
  profileSettings: { select: SETTINGS_SELECT },
} as const satisfies Prisma.UserSelect;

const notFound = () => new NotFoundException('Student not found.');

@Injectable()
export class StudentProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly overview: StudentOverviewService,
    private readonly audit: AuditService,
  ) {}

  // ── Viewing ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** GET /students/:id/profile — the profile as this viewer may see it; 404 when they may not view the student. */
  async profile(id: string, viewer: AuthUser) {
    const s = await this.prisma.user.findUnique({ where: { id }, select: STUDENT_SELECT });
    if (!s || s.role !== 'STUDENT' || !(await this.overview.mayView(viewer, s))) throw notFound();
    return this.build(s, this.kindOf(viewer, s.id));
  }

  /** GET /me/profile/preview — exactly what another student sees of my profile. */
  async preview(user: AuthUser) {
    const s = await this.prisma.user.findUnique({ where: { id: user.id }, select: STUDENT_SELECT });
    if (!s || s.role !== 'STUDENT') throw notFound();
    return this.build(s, 'student');
  }

  /** GET /me/profile — my own profile (everything) and my settings. */
  async mine(user: AuthUser) {
    const s = await this.prisma.user.findUnique({ where: { id: user.id }, select: STUDENT_SELECT });
    if (!s || s.role !== 'STUDENT') throw notFound();
    const eff = effectiveSettings(s.profileSettings);
    const out = { ...(await this.build(s, 'self')), settings: this.settingsView(eff) };
    assertProfileWhitelist(out);
    return out;
  }

  /** Who is looking at student `id`. */
  private kindOf(viewer: AuthUser, id: string): ViewerKind {
    if (viewer.id === id) return 'self';
    if (isAdmin(viewer)) return 'admin';
    if (isStudent(viewer)) return 'student';
    return 'staff';
  }

  private settingsView(eff: EffectiveSettings) {
    return { visibility: eff.visibility, discoverable: eff.discoverable, locked: eff.locked, lockReason: eff.locked ? eff.lockReason : null, bio: eff.bio };
  }

  private async build(s: Prisma.UserGetPayload<{ select: typeof STUDENT_SELECT }>, kind: ViewerKind) {
    const eff = effectiveSettings(s.profileSettings);
    const see = (f: ProfileField) => canSee(kind, f, eff);
    const programmes = s.olympiadInterests.length
      ? await this.prisma.discipline.findMany({ where: { code: { in: s.olympiadInterests } }, select: { code: true, name: true }, orderBy: { name: 'asc' } })
      : [];
    const [achievements, history] = await Promise.all([
      see('achievements') ? this.publishedAchievements(s.id, false) : Promise.resolve(null),
      see('history') ? this.history(s.id) : Promise.resolve(null),
    ]);
    const hidden = Object.fromEntries(PROFILE_FIELDS.map((f) => [f, !see(f)])) as Record<ProfileField, boolean>;
    const out = {
      id: s.id,
      viewer: kind,
      profile: {
        username: s.username,
        displayName: see('name') ? `${s.firstName} ${s.lastName}`.trim() || s.username : s.username,
        nameHidden: !see('name'),
        avatarUrl: see('picture') ? s.avatarUrl : null,
        bio: see('bio') ? eff.bio : null,
        status: STATUS_LABEL,
      },
      academic: {
        school: see('school') && s.school ? { name: s.school.name, district: s.school.district } : null,
        programmes: programmes.map((p) => ({ code: p.code, name: p.name })),
        level: s.division ? { code: s.division.code, name: s.division.name } : null,
      },
      achievements,
      history,
      hidden,
    };
    assertProfileWhitelist(out);
    return out;
  }

  /** Published official achievements (History kinds go to history unless `all`). */
  private async publishedAchievements(studentId: string, historyKinds: boolean) {
    const rows = await this.prisma.studentAchievement.findMany({
      where: { studentId, status: 'PUBLISHED' },
      orderBy: [{ year: 'desc' }, { publishedAt: 'desc' }],
      select: { id: true, kind: true, title: true, description: true, year: true, discipline: { select: { name: true } } },
    });
    return rows.filter((r) => HISTORY_KINDS.has(r.kind) === historyKinds)
      .map((r) => ({ id: r.id, kind: r.kind, title: r.title, description: r.description, year: r.year, programme: r.discipline?.name ?? null }));
  }

  /** Published results (participation only, never a mark) and published QUALIFICATION / PARTICIPATION milestones. */
  private async history(studentId: string) {
    const published = await this.prisma.testSubmission.findMany({
      where: { studentId, publishedAt: { not: null }, versionCount: { gt: 0 } },
      orderBy: { publishedAt: 'desc' },
      select: { id: true, publishedAt: true, test: { select: { title: true, closesAt: true, discipline: { select: { name: true } } } } },
    });
    const milestones = await this.publishedAchievements(studentId, true);
    return [
      ...milestones.map((m) => ({ id: m.id, kind: m.kind, title: m.title, description: m.description, year: m.year, programme: m.programme, round: null, source: 'OFFICIAL' as const })),
      ...published.map((p) => ({
        id: p.id, kind: 'PARTICIPATION' as const, title: `Took part in ${p.test.title}`, description: null,
        year: new Date(p.test.closesAt).getFullYear(), programme: p.test.discipline.name, round: p.test.title, source: 'RESULT' as const,
      })),
    ].sort((x, y) => y.year - x.year);
  }

  // ── The student's own settings ─────────────────────────────────────────────────────────────────────────────────────

  /** PUT /me/profile — bio, per-part visibility, discoverability (never official records). */
  async updateMine(user: AuthUser, dto: UpdateMyProfileDto) {
    const s = await this.prisma.user.findUnique({ where: { id: user.id }, select: { role: true, profileSettings: { select: SETTINGS_SELECT } } });
    if (!s || s.role !== 'STUDENT') throw notFound();
    const before = effectiveSettings(s.profileSettings);
    const opensToStudents = PROFILE_FIELDS.some((f) => dto[VISIBILITY_COLUMN[f]] === 'STUDENTS') || dto.discoverable === true;
    if (before.locked && opensToStudents) {
      throw new AppError(HttpStatus.FORBIDDEN, 'PROFILE_LOCKED', 'Your profile has been made private by ROF staff, so it cannot be shown to other students for now. Contact ROF if you think this is a mistake.');
    }
    const data: Prisma.StudentProfileSettingsUncheckedCreateInput = { userId: user.id };
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (dto.bio !== undefined) {
      const bio = dto.bio === '' ? null : dto.bio;
      if (bio !== before.bio) changes.bio = { from: before.bio, to: bio };
      data.bio = bio;
    }
    for (const f of PROFILE_FIELDS) {
      const col = VISIBILITY_COLUMN[f];
      const v = dto[col];
      if (v === undefined) continue;
      if (v !== before.visibility[f]) changes[col] = { from: before.visibility[f], to: v };
      data[col] = v;
    }
    if (dto.discoverable !== undefined) {
      if (dto.discoverable !== before.discoverable) changes.discoverable = { from: before.discoverable, to: dto.discoverable };
      data.discoverable = dto.discoverable;
    }
    const { userId: _u, ...update } = data;
    await this.prisma.$transaction(async (tx) => {
      await tx.studentProfileSettings.upsert({ where: { userId: user.id }, create: data, update });
      if (Object.keys(changes).length) {
        await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'STUDENT_PROFILE_UPDATED', entity: 'User', entityId: user.id, metadata: { changes } }, tx);
      }
    });
    return this.mine(user);
  }

  // ── Search ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** GET /students/search — discoverable, unlocked, active students; only parts visible to students are matched/shown. */
  async search(viewer: AuthUser, q: string, programme?: 'MATHEMATICS' | 'PHYSICS' | 'COMPUTING') {
    const term = { contains: q, mode: 'insensitive' as const };
    const rows = await this.prisma.user.findMany({
      where: {
        role: 'STUDENT', accountStatus: 'ACTIVE', id: { not: viewer.id },
        profileSettings: { is: { discoverable: true, lockedAt: null } },
        ...(programme && { olympiadInterests: { has: programme } }),
        OR: [
          { username: term },
          { AND: [{ profileSettings: { is: { showName: 'STUDENTS' } } }, { OR: [{ firstName: term }, { lastName: term }] }] },
          { AND: [{ profileSettings: { is: { showSchool: 'STUDENTS' } } }, { school: { name: term } }] },
        ],
      },
      orderBy: { username: 'asc' },
      take: 20,
      select: STUDENT_SELECT,
    });
    const out = [];
    for (const s of rows) {
      const eff = effectiveSettings(s.profileSettings);
      const see = (f: ProfileField) => canSee('student', f, eff);
      out.push({
        id: s.id,
        username: s.username,
        displayName: see('name') ? `${s.firstName} ${s.lastName}`.trim() || s.username : s.username,
        avatarUrl: see('picture') ? s.avatarUrl : null,
        school: see('school') && s.school ? { name: s.school.name } : null,
        programmes: s.olympiadInterests,
        level: s.division ? { code: s.division.code, name: s.division.name } : null,
      });
    }
    assertProfileWhitelist(out);
    return out;
  }

  // ── Correction requests ────────────────────────────────────────────────────────────────────────────────────────────

  async requestCorrection(user: AuthUser, dto: CreateCorrectionDto) {
    const open = await this.prisma.profileCorrectionRequest.count({ where: { studentId: user.id, status: 'OPEN' } });
    if (open >= 5) throw new AppError(HttpStatus.CONFLICT, 'TOO_MANY_OPEN_REQUESTS', 'You already have 5 correction requests waiting. Wait for ROF to answer them before sending another.');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.profileCorrectionRequest.create({ data: { studentId: user.id, field: dto.field, message: dto.message }, select: { id: true, field: true, message: true, status: true, createdAt: true } });
      await this.audit.log({ actorId: user.id, actorRole: user.role, action: 'PROFILE_CORRECTION_REQUESTED', entity: 'ProfileCorrectionRequest', entityId: r.id, metadata: { field: dto.field } }, tx);
      return r;
    });
  }

  myCorrections(user: AuthUser) {
    return this.prisma.profileCorrectionRequest.findMany({
      where: { studentId: user.id }, orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, field: true, message: true, status: true, response: true, createdAt: true, reviewedAt: true },
    });
  }

  // ── Staff ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async studentOrNotFound(id: string) {
    const s = await this.prisma.user.findUnique({ where: { id }, select: { id: true, role: true } });
    if (!s || s.role !== 'STUDENT') throw notFound();
  }

  /** GET /admin/students/:id/profile — a student's settings and every achievement (drafts and withdrawn included). */
  async staffView(id: string) {
    await this.studentOrNotFound(id);
    const [settings, achievements] = await Promise.all([
      this.prisma.studentProfileSettings.findUnique({ where: { userId: id }, select: { ...SETTINGS_SELECT, lockedById: true } }),
      this.prisma.studentAchievement.findMany({
        where: { studentId: id }, orderBy: [{ year: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, kind: true, title: true, description: true, year: true, status: true, publishedAt: true, withdrawnAt: true, withdrawReason: true, disciplineId: true, discipline: { select: { name: true } } },
      }),
    ]);
    const eff = effectiveSettings(settings);
    return { settings: { ...this.settingsView(eff), lockReason: eff.lockReason }, achievements };
  }

  async createAchievement(studentId: string, dto: CreateAchievementDto, actor: AuthUser) {
    await this.studentOrNotFound(studentId);
    const t = new Date();
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.studentAchievement.create({
        data: {
          studentId, kind: dto.kind, title: dto.title, description: dto.description || null, disciplineId: dto.disciplineId ?? null, year: dto.year,
          status: dto.publish ? 'PUBLISHED' : 'DRAFT', publishedAt: dto.publish ? t : null, createdById: actor.id, updatedById: actor.id,
        },
      });
      await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: dto.publish ? 'STUDENT_ACHIEVEMENT_PUBLISHED' : 'STUDENT_ACHIEVEMENT_CREATED', entity: 'StudentAchievement', entityId: a.id, metadata: { studentId, after: a } }, tx);
      return a;
    });
  }

  async updateAchievement(id: string, dto: UpdateAchievementDto, actor: AuthUser) {
    const before = await this.prisma.studentAchievement.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Achievement not found.');
    return this.prisma.$transaction(async (tx) => {
      const after = await tx.studentAchievement.update({
        where: { id },
        data: {
          ...(dto.kind !== undefined && { kind: dto.kind }), ...(dto.title !== undefined && { title: dto.title }),
          ...(dto.description !== undefined && { description: dto.description || null }), ...(dto.disciplineId !== undefined && { disciplineId: dto.disciplineId }),
          ...(dto.year !== undefined && { year: dto.year }), updatedById: actor.id,
        },
      });
      await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'STUDENT_ACHIEVEMENT_UPDATED', entity: 'StudentAchievement', entityId: id, metadata: { studentId: before.studentId, before, after } }, tx);
      return after;
    });
  }

  async publishAchievement(id: string, actor: AuthUser) {
    const before = await this.prisma.studentAchievement.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Achievement not found.');
    if (before.status === 'PUBLISHED') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_PUBLISHED', 'This achievement is already published.');
    return this.prisma.$transaction(async (tx) => {
      const after = await tx.studentAchievement.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date(), withdrawnAt: null, withdrawReason: null, updatedById: actor.id } });
      await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'STUDENT_ACHIEVEMENT_PUBLISHED', entity: 'StudentAchievement', entityId: id, metadata: { studentId: before.studentId, before: { status: before.status }, after: { status: after.status } } }, tx);
      return after;
    });
  }

  async withdrawAchievement(id: string, reason: string, actor: AuthUser) {
    const before = await this.prisma.studentAchievement.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Achievement not found.');
    if (before.status === 'WITHDRAWN') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_WITHDRAWN', 'This achievement is already withdrawn.');
    return this.prisma.$transaction(async (tx) => {
      const after = await tx.studentAchievement.update({ where: { id }, data: { status: 'WITHDRAWN', withdrawnAt: new Date(), withdrawReason: reason, updatedById: actor.id } });
      await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'STUDENT_ACHIEVEMENT_WITHDRAWN', entity: 'StudentAchievement', entityId: id, metadata: { studentId: before.studentId, reason, before: { status: before.status }, after: { status: after.status } } }, tx);
      return after;
    });
  }

  listCorrections(status?: 'OPEN' | 'RESOLVED' | 'REJECTED') {
    return this.prisma.profileCorrectionRequest.findMany({
      where: { ...(status && { status }), student: NOT_ARCHIVED }, orderBy: { createdAt: 'desc' }, take: 200,
      select: {
        id: true, field: true, message: true, status: true, response: true, createdAt: true, reviewedAt: true,
        student: { select: { id: true, username: true, firstName: true, lastName: true, school: { select: { name: true } } } },
      },
    });
  }

  async reviewCorrection(id: string, dto: ReviewCorrectionDto, actor: AuthUser) {
    const before = await this.prisma.profileCorrectionRequest.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Correction request not found.');
    if (before.status !== 'OPEN') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_REVIEWED', 'This request has already been answered.');
    return this.prisma.$transaction(async (tx) => {
      const after = await tx.profileCorrectionRequest.update({ where: { id }, data: { status: dto.status, response: dto.response, reviewedById: actor.id, reviewedAt: new Date() } });
      await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'PROFILE_CORRECTION_REVIEWED', entity: 'ProfileCorrectionRequest', entityId: id, metadata: { studentId: before.studentId, before: { status: before.status }, after: { status: dto.status, response: dto.response } } }, tx);
      return after;
    });
  }

  /** POST /admin/students/:id/profile/moderate — remove the bio and/or lock / unlock the profile (safeguarding). */
  async moderate(studentId: string, dto: ModerateProfileDto, actor: AuthUser) {
    await this.studentOrNotFound(studentId);
    if (!dto.clearBio && dto.lock === undefined) throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_DO', 'Choose what to do: remove the biography, lock the profile or unlock it.');
    const row = await this.prisma.studentProfileSettings.findUnique({ where: { userId: studentId }, select: { ...SETTINGS_SELECT, lockedById: true } });
    const before = { bio: row?.bio ?? null, locked: row?.lockedAt != null, discoverable: row?.discoverable ?? false };
    const data: Prisma.StudentProfileSettingsUncheckedUpdateInput = {
      ...(dto.clearBio && { bio: null }),
      ...(dto.lock === true && { lockedAt: new Date(), lockedById: actor.id, lockReason: dto.reason, discoverable: false }),
      ...(dto.lock === false && { lockedAt: null, lockedById: null, lockReason: null }),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.studentProfileSettings.upsert({ where: { userId: studentId }, create: { userId: studentId, ...(data as object) }, update: data });
      const after = await tx.studentProfileSettings.findUniqueOrThrow({ where: { userId: studentId }, select: { bio: true, lockedAt: true, discoverable: true } });
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'STUDENT_PROFILE_MODERATED', entity: 'User', entityId: studentId,
        metadata: { reason: dto.reason, before, after: { bio: after.bio, locked: after.lockedAt !== null, discoverable: after.discoverable } },
      }, tx);
    });
    return this.staffView(studentId);
  }
}
