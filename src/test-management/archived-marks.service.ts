/**
 * Archived marks (owner 2026-11-29: "make an Archived folder where we can find them any time"): every mark a paper move
 * discarded because it was given under the wrong test's questions. Read-only, from the move's own audit entry
 * (TEST_SUBMISSION_REASSIGNED.metadata.discardedMarks — written once per move, for the coach's move and the
 * Administrator's alike), so nothing new is stored and every past discard appears.
 *
 * Scope: Administrators every move; a Head Coach the moves whose paper came from or went to a subject they head.
 */
import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth-user.js';
import { AccessService } from '../common/access/access.service.js';
import { isAdmin } from '../common/access/roles.js';
import { PrismaService } from '../prisma/prisma.service.js';

interface DiscardedMark { question?: number; marks?: number | string | null; state?: string; markedBy?: string; comment?: string | null; round?: string; versions?: number }
interface Side { testId?: string; testTitle?: string; subjectCode?: string; subjectName?: string; level?: string | null }
interface Row { id: string; createdAt: Date; actorId: string | null; actorRole: string | null; entityId: string; metadata: Record<string, unknown> }

export interface ArchivedMark {
  movedAt: string;
  paperCode: string;
  student: string;
  fromTest: string; fromSubject: string;
  toTest: string; toSubject: string;
  question: number | null;
  marks: number | null;
  state: string;
  markedBy: string;
  comment: string | null;
  movedBy: string; movedByRole: string | null;
  reason: string;
}

@Injectable()
export class ArchivedMarksService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessService) {}

  async list(q: { q?: string; page?: number; limit?: number }, user: AuthUser) {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT "id", "createdAt", "actorId", "actorRole"::text AS "actorRole", "entityId", "metadata"
        FROM "AuditLog"
       WHERE "action" = 'TEST_SUBMISSION_REASSIGNED'
         AND jsonb_typeof("metadata"->'discardedMarks') = 'array' AND jsonb_array_length("metadata"->'discardedMarks') > 0
       ORDER BY "createdAt" DESC, "id" DESC`;
    let subjects: Set<string> | null = null;
    if (!isAdmin(user)) {
      const ids = await this.access.headedProgrammes(user);
      const codes = ids.length ? await this.prisma.discipline.findMany({ where: { id: { in: ids } }, select: { code: true } }) : [];
      subjects = new Set(codes.map((c) => c.code));
    }
    const visible = rows.filter((r) => {
      if (!subjects) return true;
      const b = (r.metadata.before ?? {}) as Side, a = (r.metadata.after ?? {}) as Side;
      return (b.subjectCode !== undefined && subjects.has(b.subjectCode)) || (a.subjectCode !== undefined && subjects.has(a.subjectCode));
    });
    const userIds = [...new Set(visible.flatMap((r) => [r.actorId, typeof r.metadata.studentId === 'string' ? r.metadata.studentId : null]).filter((x): x is string => !!x))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true, firstName: true, lastName: true } })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const name = (id: unknown) => { const u = typeof id === 'string' ? byId.get(id) : undefined; return u ? `${u.firstName} ${u.lastName}`.trim() || u.username : ''; };
    const out: ArchivedMark[] = [];
    for (const r of visible) {
      const m = r.metadata;
      const b = (m.before ?? {}) as Side, a = (m.after ?? {}) as Side;
      for (const d of (m.discardedMarks as DiscardedMark[]) ?? []) {
        const marks = d.marks === null || d.marks === undefined ? null : Number(d.marks);
        out.push({
          movedAt: new Date(r.createdAt).toISOString(),
          paperCode: typeof m.publicCode === 'string' ? m.publicCode : '',
          student: name(m.studentId),
          fromTest: b.testTitle ?? '', fromSubject: b.subjectName ?? '',
          toTest: a.testTitle ?? '', toSubject: a.subjectName ?? '',
          question: typeof d.question === 'number' ? d.question : null,
          marks: marks !== null && Number.isFinite(marks) ? marks : null,
          state: d.state ?? '',
          markedBy: d.markedBy ?? '',
          comment: d.comment ?? null,
          movedBy: (r.actorId && byId.get(r.actorId)?.username) || '',
          movedByRole: r.actorRole,
          reason: typeof m.reason === 'string' ? m.reason : '',
        });
      }
    }
    const term = q.q?.trim().toLowerCase();
    const filtered = term
      ? out.filter((x) => [x.paperCode, x.student, x.markedBy, x.movedBy, x.fromTest, x.toTest, x.fromSubject, x.toSubject].some((v) => v.toLowerCase().includes(term)))
      : out;
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
    const page = Math.max(q.page ?? 1, 1);
    const total = filtered.length;
    return { data: filtered.slice((page - 1) * limit, page * limit), meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }
}
