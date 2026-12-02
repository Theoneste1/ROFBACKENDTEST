import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import {
  ApproveMarkChangeDto, MarkChangesQueryDto, MarksReportAccessDto, RejectMarkChangeDto, MarksReportExportDto, MarksReportOptionsQueryDto, MarksReportRequestDto,
  MarksReportTemplateDto, MarksReportTemplatesQueryDto, ProposeMarkChangeDto, SubmissionFlagsDto,
} from './marks-reports.dto.js';
import { MarksReportAccessService } from './marks-report-access.service.js';
import { MarksReportsService } from './marks-reports.service.js';
import { SubmissionFlagsService } from './submission-flags.service.js';

/**
 * Programme marks reports (owner 2026-11-29): Mathematics, Physics and Computing, each on its own — every student who
 * submitted, chosen student columns, one column per question with the FINAL APPROVED mark ("—" when none, 0 only for a
 * real zero), the official total only when every question is approved, marking states and details, question analysis,
 * summaries; Excel and PDF; saved layouts per programme. tests.viewResults: Administrators every programme, a Head Coach
 * the programmes they head (checked by the service per programme); Coaches and Teachers have no access.
 */
@ApiTags('Admin · Marks reports')
@Controller('admin/marks-reports')
export class MarksReportsController {
  constructor(private readonly reports: MarksReportsService, private readonly flags: SubmissionFlagsService, private readonly coaches: MarksReportAccessService) {}

  /** The programmes; with ?programmeId, its tests, levels, schools, districts, students, columns and saved layouts. */
  @Get('options')
  @RequirePermission('tests.viewResults')
  options(@Query() q: MarksReportOptionsQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.options(q.programmeId, user);
  }

  /** The report preview (one page of rows; analysis and summaries over every row). */
  @Post('report')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('tests.viewResults')
  report(@Body() dto: MarksReportRequestDto, @CurrentUser() user: AuthUser) {
    return this.reports.report(dto, user);
  }

  /** Excel (Student Performance, Question Analysis, Marking Details, Summary) or PDF; one student with submissionId. */
  @Post('export')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('tests.viewResults')
  async export(@Body() dto: MarksReportExportDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    await this.reports.export(dto, user, res);
  }

  /** The saved layouts of one programme. */
  @Get('templates')
  @RequirePermission('tests.viewResults')
  templates(@Query() q: MarksReportTemplatesQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.templates(q.programmeId, user);
  }

  /** Save a layout (columns in order, options) for one programme. */
  @Post('templates')
  @RequirePermission('tests.viewResults')
  createTemplate(@Body() dto: MarksReportTemplateDto, @CurrentUser() user: AuthUser) {
    return this.reports.createTemplate(dto, user);
  }

  /** Change a saved layout (its author or an Administrator). */
  @Put('templates/:id')
  @RequirePermission('tests.viewResults')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MarksReportTemplateDto, @CurrentUser() user: AuthUser) {
    return this.reports.updateTemplate(id, dto, user);
  }

  /** Delete a saved layout (its author or an Administrator). */
  @Delete('templates/:id')
  @RequirePermission('tests.viewResults')
  deleteTemplate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.deleteTemplate(id, user);
  }

  /** Suspected to Cheat and Coming to Camp of one paper, with who decided, when, and the whole change history. */
  @Get('flags/:submissionId')
  @RequirePermission('tests.viewResults')
  getFlags(@Param('submissionId', ParseUUIDPipe) submissionId: string, @CurrentUser() user: AuthUser) {
    return this.flags.view({ id: submissionId }, user);
  }

  /** Record or change them (Administrators every paper, a Head Coach the subjects they head). Audited; marks never change. */
  @Put('flags/:submissionId')
  @RequirePermission('tests.viewResults')
  setFlags(@Param('submissionId', ParseUUIDPipe) submissionId: string, @Body() dto: SubmissionFlagsDto, @CurrentUser() user: AuthUser) {
    return this.flags.update({ id: submissionId }, dto, user);
  }

  /** The Coaches of a subject and whether each may use its marks report (the subject's Head Coach or an Administrator). */
  @Get('access')
  @RequirePermission('tests.viewResults')
  listAccess(@Query() q: MarksReportTemplatesQueryDto, @CurrentUser() user: AuthUser) {
    return this.coaches.listAccess(q.programmeId, user);
  }

  /** Switch a Coach's access on or off for one subject (audited). */
  @Put('access')
  @RequirePermission('tests.viewResults')
  setAccess(@Body() dto: MarksReportAccessDto, @CurrentUser() user: AuthUser) {
    return this.coaches.setAccess(dto.programmeId, dto.coachId, dto.granted, user);
  }

  /** Mark changes Coaches made from the report (Administrators every one, a Head Coach the subjects they head). */
  @Get('mark-changes')
  @RequirePermission('tests.viewResults')
  markChanges(@Query() q: MarkChangesQueryDto, @CurrentUser() user: AuthUser) {
    return this.coaches.list(q, user);
  }

  /**
   * Approve a PENDING mark change request (Google Workspace stage 4: proposed in a spreadsheet): the subject's Head Coach
   * or an Administrator (checked by the service). Applied exactly as a marks-report correction; 409 if the approved mark
   * changed since the request was made.
   */
  @Post('mark-changes/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('tests.viewResults')
  approveMarkChange(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveMarkChangeDto, @CurrentUser() user: AuthUser) {
    return this.coaches.decide(id, 'APPROVE', dto.note, user);
  }

  /** Reject a PENDING mark change request, with the reason (the approved mark stays). */
  @Post('mark-changes/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('tests.viewResults')
  rejectMarkChange(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectMarkChangeDto, @CurrentUser() user: AuthUser) {
    return this.coaches.decide(id, 'REJECT', dto.note, user);
  }
}

/**
 * The marks report for Coaches whose Head Coach (or an Administrator) gave them access to a subject (owner 2026-11-30):
 * the same report, filters, exports and layouts as /admin/marks-reports, limited to those subjects (checked by the
 * service), plus changing approved marks (applied at once, history kept). tests.mark: Coaches and Head Coaches.
 */
@ApiTags('Tests · Marking')
@Controller('marking/marks-reports')
export class CoachMarksReportsController {
  constructor(private readonly reports: MarksReportsService, private readonly flags: SubmissionFlagsService, private readonly coaches: MarksReportAccessService) {}

  @Get('options')
  @RequirePermission('tests.mark')
  options(@Query() q: MarksReportOptionsQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.options(q.programmeId, user);
  }

  @Post('report')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('tests.mark')
  report(@Body() dto: MarksReportRequestDto, @CurrentUser() user: AuthUser) {
    return this.reports.report(dto, user);
  }

  @Post('export')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('tests.mark')
  async export(@Body() dto: MarksReportExportDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    await this.reports.export(dto, user, res);
  }

  @Get('templates')
  @RequirePermission('tests.mark')
  templates(@Query() q: MarksReportTemplatesQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.templates(q.programmeId, user);
  }

  @Post('templates')
  @RequirePermission('tests.mark')
  createTemplate(@Body() dto: MarksReportTemplateDto, @CurrentUser() user: AuthUser) {
    return this.reports.createTemplate(dto, user);
  }

  @Put('templates/:id')
  @RequirePermission('tests.mark')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MarksReportTemplateDto, @CurrentUser() user: AuthUser) {
    return this.reports.updateTemplate(id, dto, user);
  }

  @Delete('templates/:id')
  @RequirePermission('tests.mark')
  deleteTemplate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.deleteTemplate(id, user);
  }

  @Get('flags/:submissionId')
  @RequirePermission('tests.mark')
  getFlags(@Param('submissionId', ParseUUIDPipe) submissionId: string, @CurrentUser() user: AuthUser) {
    return this.flags.view({ id: submissionId }, user);
  }

  @Put('flags/:submissionId')
  @RequirePermission('tests.mark')
  setFlags(@Param('submissionId', ParseUUIDPipe) submissionId: string, @Body() dto: SubmissionFlagsDto, @CurrentUser() user: AuthUser) {
    return this.flags.update({ id: submissionId }, dto, user);
  }

  /** My mark changes (?programmeId, ?submissionId). */
  @Get('mark-changes')
  @RequirePermission('tests.mark')
  markChanges(@Query() q: MarkChangesQueryDto, @CurrentUser() user: AuthUser) {
    return this.coaches.list(q, user);
  }

  /** Change one approved question mark (with a reason): applied at once, the old mark kept as history; audited. */
  @Post('mark-changes')
  @RequirePermission('tests.mark')
  change(@Body() dto: ProposeMarkChangeDto, @CurrentUser() user: AuthUser) {
    return this.coaches.change(dto, user);
  }
}

/**
 * Suspected to Cheat / Coming to Camp from the marking screens (owner 2026-11-30): a Coach or Head Coach records them on
 * a paper of a subject they coach, mark or head, by the paper's code. The same rules and audit as the report's.
 */
@ApiTags('Tests · Marking')
@Controller('marking/papers')
export class MarkingPaperFlagsController {
  constructor(private readonly flags: SubmissionFlagsService) {}

  /** The paper's two decisions and their history. */
  @Get(':code/flags')
  @RequirePermission('tests.mark')
  get(@Param('code') code: string, @CurrentUser() user: AuthUser) {
    return this.flags.view({ publicCode: code }, user);
  }

  /** Record or change them. */
  @Put(':code/flags')
  @RequirePermission('tests.mark')
  set(@Param('code') code: string, @Body() dto: SubmissionFlagsDto, @CurrentUser() user: AuthUser) {
    return this.flags.update({ publicCode: code }, dto, user);
  }
}
