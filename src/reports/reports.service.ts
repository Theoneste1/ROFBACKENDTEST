import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { AppError } from '../common/errors/app-error.js';
import { OPEN_REVIEW_STATUSES } from '../submissions/submissions.constants.js';
import { Prisma } from '../generated/prisma/client.js';
import { csvBatchSize, idBatches, keysetBatches, mapBatches, type CsvExport } from './csv.js';
import { ReportScopeService } from './report-scope.js';
import type { ReportFiltersDto } from './dto/report-filters.dto.js';
import type { AuthUser } from '../common/auth-user.js';
import { visibleUsersWhere } from '../common/access/super-admin-privacy.js';
import { NOT_ARCHIVED } from '../users/not-archived.js';

/** Coaches per batch for the workload export: each row loads that coach's reviews. */
const WORKLOAD_BATCH = 200;

/**
 * The admin "action required" overview and the original CSV exports (results,
 * student progress, mentor workload). The filtered dashboard and reports live
 * in DashboardService, UserReportsService and AcademicReportsService.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope:  ReportScopeService,
  ) {}

  /** Headline numbers for the admin dashboard. Active Super Administrators are counted only for a Super Administrator (privacy). */
  async overview(viewer: AuthUser) {
    const [usersByRole, studentsByDivision, pendingStudents, pendingMentors, assignmentsByStatus, submissionsByStatus, failedEmails, divisions] =
      await Promise.all([
        this.prisma.user.groupBy({ by: ['role'], where: { AND: [{ isActive: true }, visibleUsersWhere(viewer)] }, _count: { _all: true } }),
        this.prisma.user.groupBy({ by: ['divisionId'], where: { role: 'STUDENT', isActive: true }, _count: { _all: true } }),
        this.prisma.user.count({ where: { role: 'STUDENT', isApproved: false, isActive: true } }),
        this.prisma.mentorRequest.count({ where: { status: 'PENDING' } }),
        this.prisma.assignment.groupBy({ by: ['status'], _count: { _all: true } }),
        this.prisma.submission.groupBy({ by: ['status'], _count: { _all: true } }),
        this.prisma.emailDelivery.count({ where: { status: 'FAILED' } }),
        this.prisma.division.findMany({ select: { id: true, code: true, name: true } }),
      ]);

    const toMap = <T extends { _count: { _all: number } }>(rows: T[], key: (r: T) => string | null) =>
      Object.fromEntries(rows.map((r) => [key(r) ?? 'NONE', r._count._all]));

    return {
      generatedAt: new Date(),
      activeUsers: toMap(usersByRole, (r) => r.role),
      studentsByDivision: divisions.map((d) => ({
        ...d,
        students: studentsByDivision.find((s) => s.divisionId === d.id)?._count._all ?? 0,
      })),
      actionRequired: {
        studentsAwaitingApproval:    pendingStudents,
        mentorApplications:          pendingMentors,
        assignmentsAwaitingApproval: assignmentsByStatus.find((a) => a.status === 'PENDING_APPROVAL')?._count._all ?? 0,
        submissionsToDistribute:     submissionsByStatus.find((s) => s.status === 'SUBMITTED')?._count._all ?? 0,
        reviewsAwaitingApproval:     submissionsByStatus.find((s) => s.status === 'SUBMITTED_TO_ADMIN')?._count._all ?? 0,
        resultsReadyToPublish:       submissionsByStatus.find((s) => s.status === 'APPROVED')?._count._all ?? 0,
        failedEmails,
      },
      assignments: toMap(assignmentsByStatus, (r) => r.status),
      submissions: toMap(submissionsByStatus, (r) => r.status),
    };
  }

  /**
   * One row per submission with its result, for one assignment or one course ×
   * division. The shared report filters apply: the academic year (default: the
   * current year; with assignmentId only when given explicitly, since the
   * assignment already fixes it), and from/to = submitted between.
   */
  async resultsCsv(q: ReportFiltersDto & { assignmentId?: string }, user: AuthUser): Promise<CsvExport> {
    if (!q.assignmentId && !(q.courseId && q.divisionId)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'FILTER_REQUIRED', 'Choose an assignment, or a course and a level, to build this report.');
    }
    const s = await this.scope.resolve(q.assignmentId && !q.academicYearId ? { ...q, academicYearId: 'all' } : q, user);
    const range = this.scope.range(s);
    const where: Prisma.SubmissionWhereInput = {
      ...(q.assignmentId && { assignmentId: q.assignmentId }),
      assignment: this.scope.assignmentWhere(s),
      ...(range && { submittedAt: range }),
    };
    // Ordered through relations (deadline, the student's last name, id): the order is taken once,
    // then rows are read by id a batch at a time (idBatches) — not OFFSET pages re-sorting everything.
    const order = await this.prisma.submission.findMany({
      where,
      orderBy: [{ assignment: { deadline: 'asc' } }, { student: { lastName: 'asc' } }, { id: 'asc' }],
      select: { id: true },
    });
    const pages = idBatches(order.map((o) => o.id), (ids) => this.prisma.submission.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, status: true, pointsAwarded: true, isLate: true,
        revisionCount: true, submittedAt: true, publishedAt: true,
        publishedReview: { select: { score: true, percentage: true } },
        currentReview:   { select: { mentor: { select: { firstName: true, lastName: true } } } },
        assignment: { select: { title: true, maximumMarks: true, course: { select: { title: true } }, division: { select: { name: true } } } },
        student:    { select: { firstName: true, lastName: true, username: true, gradeLevel: true, school: { select: { name: true } } } },
      },
    }));

    return {
      headers: ['Course', 'Division', 'Assignment', 'Student', 'Username', 'Grade', 'School', 'Status',
       'Score', 'Max marks', 'Percentage', 'Points', 'Late', 'Resubmissions', 'Coach', 'Submitted at', 'Published at'],
      batches: mapBatches(pages, (rows) => rows.map((r) => [
        r.assignment.course.title, r.assignment.division.name, r.assignment.title,
        `${r.student.firstName} ${r.student.lastName}`, r.student.username, r.student.gradeLevel,
        r.student.school?.name, r.status,
        r.publishedReview?.score ?? null, r.assignment.maximumMarks,
        r.publishedReview?.percentage ?? null, r.pointsAwarded,
        r.isLate ? 'yes' : 'no', r.revisionCount,
        r.currentReview ? `${r.currentReview.mentor.firstName} ${r.currentReview.mentor.lastName}` : null,
        r.submittedAt, r.publishedAt,
      ])),
    };
  }

  /** One row per student in a division with course progress and results summary. */
  async studentProgressCsv(divisionId: string): Promise<CsvExport> {
    const division = await this.prisma.division.findUnique({ where: { id: divisionId } });
    if (!division) throw new NotFoundException('Division not found.');

    // The course columns are known first; the students are then read a batch at a time.
    const courses = await this.prisma.course.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, title: true } });
    const pages = keysetBatches((page) => this.prisma.user.findMany({
        where:   { role: 'STUDENT', divisionId, ...NOT_ARCHIVED },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
        ...page,
        select: {
          id: true, firstName: true, lastName: true, username: true, email: true, gradeLevel: true,
          isActive: true, points: true, problemsSolved: true, lastLoginAt: true,
          school: { select: { name: true } },
          courseEnrollments: { select: { courseId: true, status: true } },
          submissions: { select: { status: true, publishedReview: { select: { percentage: true } } } },
        },
      }), csvBatchSize());

    return {
      headers: ['Student', 'Username', 'Email', 'Grade', 'School', 'Active', 'Points', 'Results published',
       'Average %', 'Submissions', ...courses.map((c) => `${c.title} status`), 'Last login'],
      batches: mapBatches(pages, (students) => students.map((s) => {
        const published = s.submissions.filter((x) => x.status === 'PUBLISHED');
        const avg = published.length
          ? Math.round((published.reduce((a, x) => a + (x.publishedReview?.percentage ?? 0), 0) / published.length) * 10) / 10
          : null;
        return [
          `${s.firstName} ${s.lastName}`, s.username, s.email, s.gradeLevel, s.school?.name,
          s.isActive ? 'yes' : 'no', s.points, published.length, avg, s.submissions.length,
          ...courses.map((c) => s.courseEnrollments.find((e) => e.courseId === c.id)?.status ?? 'UNROLLED'),
          s.lastLoginAt,
        ];
      })),
    };
  }

  /** One row per mentor: scopes, open reviews, completed reviews and turnaround. */
  async mentorWorkloadCsv(): Promise<CsvExport> {
    const pages = keysetBatches((page) => this.prisma.user.findMany({
      where:   { role: 'MENTOR', ...NOT_ARCHIVED },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      ...page,
      select: {
        id: true, firstName: true, lastName: true, username: true, email: true, isActive: true,
        mentorAssignments: {
          where:  { isActive: true },
          select: { course: { select: { title: true } }, division: { select: { name: true } } },
        },
        reviews: { select: { status: true, assignedAt: true, returnedAt: true } },
      },
    }), Math.min(WORKLOAD_BATCH, csvBatchSize()));

    return {
      headers: ['Coach', 'Username', 'Email', 'Active', 'Teaching', 'Open reviews', 'Returned reviews', 'Average review hours'],
      batches: mapBatches(pages, (mentors) => mentors.map((m) => {
        const open     = m.reviews.filter((r) => OPEN_REVIEW_STATUSES.includes(r.status)).length;
        const returned = m.reviews.filter((r) => r.returnedAt);
        const hours = returned.map((r) => (r.returnedAt!.getTime() - r.assignedAt.getTime()) / 3_600_000);
        return [
          `${m.firstName} ${m.lastName}`, m.username, m.email, m.isActive ? 'yes' : 'no',
          m.mentorAssignments.map((a) => `${a.course.title} (${a.division.name})`).join('; '),
          open, returned.length,
          hours.length ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10 : null,
        ];
      })),
    };
  }
}
