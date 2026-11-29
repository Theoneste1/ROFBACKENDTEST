import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import {
  MarksReportExportDto, MarksReportOptionsQueryDto, MarksReportRequestDto, MarksReportTemplateDto, MarksReportTemplatesQueryDto,
} from './marks-reports.dto.js';
import { MarksReportsService } from './marks-reports.service.js';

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
  constructor(private readonly reports: MarksReportsService) {}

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
}
