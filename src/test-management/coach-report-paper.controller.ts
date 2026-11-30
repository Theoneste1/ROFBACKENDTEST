import { Controller, Get, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { AppError } from '../common/errors/app-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TestSubmissionsService } from './test-submissions.service.js';

const isDownload = (v: string | undefined) => v === '1' || v === 'true';

/**
 * "Open paper" in the marks report for a Coach given access to the subject's report (owner 2026-11-30): the submitted
 * answer and its pages, read-only — the same content as the staff Submissions page. tests.mark; the Coach must hold
 * MarksReportAccess for the test's subject (403 REPORT_ACCESS_REQUIRED otherwise), checked on every request.
 */
@ApiTags('Tests · Marking')
@Controller('marking/marks-reports/papers')
export class CoachReportPaperController {
  constructor(private readonly prisma: PrismaService, private readonly submissions: TestSubmissionsService) {}

  private async assertAccess(testId: string, user: AuthUser) {
    const test = await this.prisma.test.findUnique({ where: { id: testId }, select: { disciplineId: true } });
    const granted = test ? await this.prisma.marksReportAccess.count({ where: { coachId: user.id, disciplineId: test.disciplineId } }) : 0;
    if (!granted) {
      throw new AppError(HttpStatus.FORBIDDEN, 'REPORT_ACCESS_REQUIRED', "You need marks report access for this subject to open its papers. Ask the subject's Head Coach.");
    }
  }

  /** The paper: every version, its pages and typed answer. */
  @Get(':testId/:submissionId')
  @RequirePermission('tests.mark')
  async get(@Param('testId', ParseUUIDPipe) testId: string, @Param('submissionId', ParseUUIDPipe) submissionId: string, @CurrentUser() user: AuthUser) {
    await this.assertAccess(testId, user);
    return this.submissions.staffDetail(testId, submissionId, user, true);
  }

  /** One page of a version. */
  @Get(':testId/:submissionId/versions/:versionId/pages/:page')
  @RequirePermission('tests.mark')
  async page(
    @Param('testId', ParseUUIDPipe) testId: string, @Param('submissionId', ParseUUIDPipe) submissionId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string, @Param('page', ParseIntPipe) page: number,
    @Query('download') download: string | undefined, @CurrentUser() user: AuthUser, @Res() res: Response,
  ) {
    await this.assertAccess(testId, user);
    await this.submissions.sendStaffPage(testId, submissionId, versionId, page, user, res, isDownload(download), true);
  }
}
