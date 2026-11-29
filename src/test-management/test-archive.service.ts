/**
 * Archive a test (owner 2026-11-29: "allow archiving of any test, to reduce duplicate tests; Coaches and Head Coaches too").
 *
 * An archived test is HIDDEN, never deleted: it leaves the students' and teachers' test lists, the default test lists of
 * Administrators and Head Coaches, and every destination list of a paper move; it accepts no new answers (it behaves as
 * not published for answering). Anyone who may archive it sees it under the "Archived" filter and may restore it.
 *
 * Only a test with NO submitted answers (no version) can be archived: a duplicate that already has answers is emptied
 * first by moving them to the right test (Reassign / "Wrong test? Move this paper").
 *
 * Who (owner decision): Administrators any test; Head Coaches and Coaches the tests of their own subjects — the
 * programmes they belong to (or head) and the subjects they are authorised to mark. A reason (3–500 characters) is
 * required; TEST_ARCHIVED / TEST_RESTORED are audited with the reason and the actor's role.
 */
import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import { isAdmin } from '../common/access/roles.js';
import type { AuthUser } from '../common/auth-user.js';
import { AppError } from '../common/errors/app-error.js';
import { pageArgs, paginated } from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { lockTest, testNotFound } from './tests.service.js';

export interface ListArchivableTestsQuery { archived?: boolean; q?: string; page?: number; limit?: number }

@Injectable()
export class TestArchiveService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** 'all' for Administrators; otherwise the subjects of the caller's active programmes and active marker authorisations. */
  async subjectsOf(user: AuthUser): Promise<'all' | string[]> {
    if (isAdmin(user)) return 'all';
    const [memberships, authorisations] = await Promise.all([
      this.prisma.programmeMembership.findMany({ where: { userId: user.id, isActive: true }, select: { disciplineId: true } }),
      this.prisma.markerAuthorization.findMany({ where: { coachId: user.id, revokedAt: null }, select: { disciplineId: true } }),
    ]);
    return [...new Set([...memberships, ...authorisations].map((x) => x.disciplineId))].sort();
  }

  /** The tests the caller may archive (their subjects), archived or not; with the number of submitted answers. */
  async list(q: ListArchivableTestsQuery, user: AuthUser) {
    const subjects = await this.subjectsOf(user);
    const where: Prisma.TestWhereInput = {
      ...(subjects === 'all' ? {} : { disciplineId: { in: subjects } }),
      archivedAt: q.archived ? { not: null } : null,
      ...(q.q && { title: { contains: q.q, mode: 'insensitive' } }),
    };
    const { page, limit, skip, take } = pageArgs(q);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.test.findMany({
        where, skip, take, orderBy: [{ discipline: { name: 'asc' } }, { title: 'asc' }, { id: 'asc' }],
        select: {
          id: true, title: true, division: true, status: true, opensAt: true, closesAt: true, archivedAt: true, archiveReason: true,
          discipline: { select: { id: true, code: true, name: true } },
        },
      }),
      this.prisma.test.count({ where }),
    ]);
    const counts = rows.length
      ? await this.prisma.testSubmission.groupBy({ by: ['testId'], where: { testId: { in: rows.map((r) => r.id) }, versionCount: { gt: 0 } }, _count: { _all: true }, orderBy: { testId: 'asc' } })
      : [];
    const submittedOf = new Map(counts.map((c) => [c.testId, (c._count as { _all: number })._all]));
    return paginated(rows.map((r) => {
      const submitted = submittedOf.get(r.id) ?? 0;
      return {
        id: r.id, title: r.title, subject: r.discipline, division: r.division, status: r.status, opensAt: r.opensAt, closesAt: r.closesAt,
        archived: r.archivedAt !== null, archivedAt: r.archivedAt, archiveReason: r.archiveReason, submittedAnswers: submitted,
        canArchive: r.archivedAt === null && submitted === 0,
      };
    }), total, page, limit);
  }

  async archive(testId: string, reason: string, user: AuthUser) {
    const why = reason.trim();
    if (why.length < 3) throw new AppError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED', 'Give the reason for archiving this test (at least 3 characters). It is kept in the audit log.');
    await this.inScope(testId, user);
    return this.prisma.$transaction(async (tx) => {
      const test = await lockTest(tx, testId);
      if (test.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'TEST_ALREADY_ARCHIVED', 'This test is already archived.');
      // Under the test's row lock: a submission holds the row FOR SHARE, so this count and a new answer never race.
      const submitted = await tx.testSubmission.count({ where: { testId, versionCount: { gt: 0 } } });
      if (submitted > 0) {
        throw new AppError(HttpStatus.CONFLICT, 'TEST_HAS_ANSWERS',
          `This test has ${submitted} submitted answer${submitted === 1 ? '' : 's'}. Move ${submitted === 1 ? 'it' : 'them'} to the right test first (Reassign), then archive it.`,
          { submittedAnswers: submitted });
      }
      const now = new Date();
      await tx.test.update({ where: { id: testId }, data: { archivedAt: now, archivedById: user.id, archiveReason: why } });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'TEST_ARCHIVED', entity: 'Test', entityId: testId,
        metadata: { subjectId: test.disciplineId, title: test.title, status: test.status, reason: why },
      }, tx);
      return { id: testId, archived: true, archivedAt: now, message: `"${test.title}" is archived. It is hidden from every list; find it under Archived to restore it.` };
    });
  }

  async restore(testId: string, reason: string | undefined, user: AuthUser) {
    await this.inScope(testId, user);
    return this.prisma.$transaction(async (tx) => {
      const test = await lockTest(tx, testId);
      if (!test.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'TEST_NOT_ARCHIVED', 'This test is not archived.');
      await tx.test.update({ where: { id: testId }, data: { archivedAt: null, archivedById: null, archiveReason: null } });
      await this.audit.log({
        actorId: user.id, actorRole: user.role, action: 'TEST_RESTORED', entity: 'Test', entityId: testId,
        metadata: { subjectId: test.disciplineId, title: test.title, archivedAt: test.archivedAt.toISOString(), archiveReason: test.archiveReason, reason: reason?.trim() || null },
      }, tx);
      return { id: testId, archived: false, message: `"${test.title}" is restored.` };
    });
  }

  /** 404 when the test does not exist; 403 when it is not one of the caller's subjects. */
  private async inScope(testId: string, user: AuthUser) {
    const t = await this.prisma.test.findUnique({ where: { id: testId }, select: { disciplineId: true } });
    if (!t) throw testNotFound();
    const subjects = await this.subjectsOf(user);
    if (subjects !== 'all' && !subjects.includes(t.disciplineId)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'SCOPE_FORBIDDEN', 'You can archive only the tests of your own subjects. Ask a Head Coach of that subject or an Administrator.');
    }
  }
}
