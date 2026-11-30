/**
 * Suspected to Cheat / Coming to Camp (owner 2026-11-30, marks report §13): two staff decisions per submitted paper.
 *
 *   - Suspected to Cheat: Not assessed (default) / Yes / No; with Yes, an optional short note. Who decided and when.
 *   - Coming to Camp: Not decided (default) / Yes / No. Who updated it and when.
 *
 * Neither ever changes a mark, a total, a result or a ranking, and neither is inferred from marks. Every change is an
 * audit entry SUBMISSION_FLAG_CHANGED (field, from, to, note), which is also the history shown with the flags. The
 * notes are never part of a public profile (student-profiles reads none of this) and are shown only to the people below.
 *
 * Who: Administrators every paper; a Head Coach the papers of the subjects they head; a Coach the papers of the subjects
 * of their active programmes or that they are authorised to mark (the coaches' existing reach). Checked here on every
 * read and write; the controllers only add the role permission.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AccessService } from '../common/access/access.service.js';
import { isAdmin, isCoach, isHeadCoach } from '../common/access/roles.js';
import { AppError } from '../common/errors/app-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const CHEATING_VALUES = ['NOT_ASSESSED', 'YES', 'NO'] as const;
export const CAMP_VALUES = ['NOT_DECIDED', 'YES', 'NO'] as const;
export type CheatingValue = (typeof CHEATING_VALUES)[number];
export type CampValue = (typeof CAMP_VALUES)[number];

export const CHEATING_LABEL: Record<CheatingValue, string> = { NOT_ASSESSED: 'Not assessed', YES: 'Yes', NO: 'No' };
export const CAMP_LABEL: Record<CampValue, string> = { NOT_DECIDED: 'Not decided', YES: 'Yes', NO: 'No' };

/** One paper's flags as the report and the panels read them (defaults when nothing is recorded). */
export interface FlagValues {
  suspectedCheating: CheatingValue;
  cheatingNote: string | null;
  cheatingBy: string | null;
  cheatingAt: string | null;
  comingToCamp: CampValue;
  campBy: string | null;
  campAt: string | null;
}

export const NO_FLAGS: FlagValues = {
  suspectedCheating: 'NOT_ASSESSED', cheatingNote: null, cheatingBy: null, cheatingAt: null,
  comingToCamp: 'NOT_DECIDED', campBy: null, campAt: null,
};

export interface FlagChange { suspectedCheating?: CheatingValue; cheatingNote?: string | null; comingToCamp?: CampValue }

const person = (u: { firstName: string; lastName: string; username: string } | null | undefined) =>
  (u ? `${u.firstName} ${u.lastName}`.trim() || u.username : null);
const who = { select: { firstName: true, lastName: true, username: true } } as const;

const notAllowed = () => new AppError(HttpStatus.FORBIDDEN, 'FLAGS_FORBIDDEN',
  'You can only record Suspected to Cheat and Coming to Camp for papers of the subjects you head, coach or mark. Ask an Administrator if this paper should be yours.');
const notFound = () => new AppError(HttpStatus.NOT_FOUND, 'SUBMISSION_NOT_FOUND', 'This paper does not exist (it may have been moved). Reload the page.');

@Injectable()
export class SubmissionFlagsService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessService, private readonly audit: AuditService) {}

  /** May this person see and record the flags of a paper of this subject? */
  async mayFlag(user: AuthUser, disciplineId: string): Promise<boolean> {
    if (isAdmin(user)) return true;
    if (isHeadCoach(user)) return (await this.access.headedProgrammes(user)).includes(disciplineId);
    if (isCoach(user)) {
      const [member, authorised] = await Promise.all([
        this.prisma.programmeMembership.count({ where: { userId: user.id, disciplineId, isActive: true } }),
        this.prisma.markerAuthorization.count({ where: { coachId: user.id, disciplineId, revokedAt: null } }),
      ]);
      const granted = await this.prisma.marksReportAccess.count({ where: { coachId: user.id, disciplineId } });
      return member + authorised + granted > 0;
    }
    return false;
  }

  private async paper(where: { id: string } | { publicCode: string }, user: AuthUser) {
    const s = await this.prisma.testSubmission.findUnique({ where, select: { id: true, publicCode: true, versionCount: true, test: { select: { disciplineId: true } } } });
    if (!s || s.versionCount === 0) throw notFound();
    if (!(await this.mayFlag(user, s.test.disciplineId))) throw notAllowed();
    return s;
  }

  /** The flags of many papers at once (the report); papers with nothing recorded get the defaults. */
  async flagsFor(submissionIds: string[]): Promise<Map<string, FlagValues>> {
    const rows = submissionIds.length
      ? await this.prisma.submissionFlag.findMany({ where: { submissionId: { in: submissionIds } }, include: { cheatingBy: who, campBy: who } })
      : [];
    return new Map(rows.map((r) => [r.submissionId, {
      suspectedCheating: r.suspectedCheating, cheatingNote: r.cheatingNote, cheatingBy: person(r.cheatingBy), cheatingAt: r.cheatingAt?.toISOString() ?? null,
      comingToCamp: r.comingToCamp, campBy: person(r.campBy), campAt: r.campAt?.toISOString() ?? null,
    }]));
  }

  /** One paper: its flags and their whole history (newest first). */
  async view(where: { id: string } | { publicCode: string }, user: AuthUser) {
    const s = await this.paper(where, user);
    const current = (await this.flagsFor([s.id])).get(s.id) ?? NO_FLAGS;
    const log = await this.prisma.auditLog.findMany({
      where: { action: 'SUBMISSION_FLAG_CHANGED', entity: 'TestSubmission', entityId: s.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
      select: { id: true, createdAt: true, actorId: true, actorRole: true, metadata: true },
    });
    const actors = await this.prisma.user.findMany({ where: { id: { in: [...new Set(log.map((l) => l.actorId).filter((x): x is string => !!x))] } }, select: { id: true, firstName: true, lastName: true, username: true } });
    const byId = new Map(actors.map((a) => [a.id, a]));
    const history = log.map((l) => {
      const m = (l.metadata ?? {}) as { field?: string; from?: string; to?: string; note?: string | null };
      return {
        id: l.id, at: l.createdAt.toISOString(), by: person(l.actorId ? byId.get(l.actorId) : null), role: l.actorRole,
        field: m.field ?? '', from: m.from ?? null, to: m.to ?? null, note: m.note ?? null,
      };
    });
    return { submissionId: s.id, paperCode: s.publicCode, ...current, history };
  }

  /**
   * Record or change one or both decisions. A note belongs only to "Yes" (it is cleared otherwise). Only what actually
   * changes is written and audited; who and when are kept per field.
   */
  async update(where: { id: string } | { publicCode: string }, change: FlagChange, user: AuthUser) {
    const s = await this.paper(where, user);
    if (change.suspectedCheating === undefined && change.comingToCamp === undefined && change.cheatingNote === undefined) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_CHANGE', 'Choose Suspected to Cheat or Coming to Camp (or change the note) before saving.');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // One writer at a time per paper: the row (or its absence) is read under the paper's lock.
      await tx.$queryRaw`SELECT 1 FROM "TestSubmission" WHERE "id" = ${s.id} FOR UPDATE`;
      const before = await tx.submissionFlag.findUnique({ where: { submissionId: s.id } });
      const oldCheat = (before?.suspectedCheating ?? 'NOT_ASSESSED') as CheatingValue;
      const oldNote = before?.cheatingNote ?? null;
      const oldCamp = (before?.comingToCamp ?? 'NOT_DECIDED') as CampValue;
      const newCheat = change.suspectedCheating ?? oldCheat;
      const rawNote = change.cheatingNote === undefined ? oldNote : (change.cheatingNote?.trim() || null);
      const newNote = newCheat === 'YES' ? rawNote : null;
      if (change.cheatingNote && change.cheatingNote.trim() && newCheat !== 'YES') {
        throw new AppError(HttpStatus.BAD_REQUEST, 'NOTE_NEEDS_YES', 'A note can only be added when Suspected to Cheat is Yes. Choose Yes first, or remove the note.');
      }
      const newCamp = change.comingToCamp ?? oldCamp;
      const cheatChanged = newCheat !== oldCheat || newNote !== oldNote;
      const campChanged = newCamp !== oldCamp;
      if (!cheatChanged && !campChanged) return;
      const data = {
        suspectedCheating: newCheat, cheatingNote: newNote, comingToCamp: newCamp,
        ...(cheatChanged && { cheatingById: user.id, cheatingAt: now }),
        ...(campChanged && { campById: user.id, campAt: now }),
      };
      await tx.submissionFlag.upsert({ where: { submissionId: s.id }, create: { submissionId: s.id, ...data }, update: data });
      const base = { actorId: user.id, actorRole: user.role, action: 'SUBMISSION_FLAG_CHANGED', entity: 'TestSubmission', entityId: s.id };
      await this.audit.logMany([
        ...(cheatChanged ? [{ ...base, metadata: { field: 'SUSPECTED_CHEATING', paperCode: s.publicCode, from: oldCheat, to: newCheat, note: newNote, previousNote: oldNote } }] : []),
        ...(campChanged ? [{ ...base, metadata: { field: 'COMING_TO_CAMP', paperCode: s.publicCode, from: oldCamp, to: newCamp } }] : []),
      ], tx);
    });
    return this.view({ id: s.id }, user);
  }
}
