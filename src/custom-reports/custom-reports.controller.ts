import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { Authenticated } from '../common/decorators/authenticated.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import {
  ReportDefinitionDto, ReportExportQueryDto, ReportPageQueryDto, ReportRunQueryDto, SaveReportDto, SetReportGrantsDto,
} from './custom-reports.dto.js';
import { CustomReportsService } from './custom-reports.service.js';

/** POST …/camp-assignments: the camp, and its subject when the camp is for every subject. */
class ReportCampAssignDto {
  @IsUUID() campId!: string;
  @IsOptional() @IsUUID() disciplineId?: string;
}

/**
 * Custom reports (owner 2026-11-22). Building them: reports.build (Administrators). Using a shared report: any
 * signed-in user — the report's grants decide (view, download, edit), checked by the service on every call; anyone
 * without a level gets 404.
 */
@ApiTags('custom-reports')
@Controller('reports')
export class CustomReportsController {
  constructor(private readonly reports: CustomReportsService) {}

  /** The sources and their fields, and the filter conditions (for the builder). */
  @Get('sources')
  @RequirePermission('reports.build')
  sources(@CurrentUser() user: AuthUser) {
    return this.reports.catalogue(user);
  }

  /** The reports the caller may open, with their levels on each. */
  @Get()
  @Authenticated()
  list(@CurrentUser() user: AuthUser) {
    return this.reports.list(user);
  }

  @Post()
  @RequirePermission('reports.build')
  create(@Body() body: SaveReportDto, @CurrentUser() user: AuthUser) {
    return this.reports.create(body, user);
  }

  /** An unsaved definition's first rows. */
  @Post('preview')
  @RequirePermission('reports.build')
  preview(@Body() body: ReportDefinitionDto, @Query() q: ReportPageQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.preview(body, user, q.page, q.limit);
  }

  /** How many students a saved report lists today (owner 2027-01-01: before inviting them to a camp). */
  @Get(':id/students')
  @RequirePermission('campInvitations.select')
  async reportStudents(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const { name, ids } = await this.reports.studentIdsOf(id, user);
    return { report: { id, name }, students: ids.length };
  }

  /** Invite a saved report's students to a camp { campId, disciplineId? } — drafts; published later in Camp invitations. */
  @Post(':id/camp-assignments')
  @RequirePermission('campInvitations.select')
  assignToCamp(@Param('id', ParseUUIDPipe) id: string, @Body() body: ReportCampAssignDto, @CurrentUser() user: AuthUser) {
    return this.reports.assignReportToCamp(id, body.campId, body.disciplineId, user);
  }

  @Get(':id')
  @Authenticated()
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.get(id, user);
  }

  /** Change the definition (edit level). */
  @Put(':id')
  @Authenticated()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveReportDto, @CurrentUser() user: AuthUser) {
    return this.reports.update(id, body, user);
  }

  /** Remove it (its creator or a builder); kept for history. */
  @Delete(':id')
  @Authenticated()
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.remove(id, user);
  }

  /** A changed definition's first rows (edit level). */
  @Post(':id/preview')
  @Authenticated()
  previewFor(@Param('id', ParseUUIDPipe) id: string, @Body() body: ReportDefinitionDto, @Query() q: ReportPageQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.previewFor(id, body, user, q.page, q.limit);
  }

  /** The report's rows, a page at a time (view level). */
  @Get(':id/run')
  @Authenticated()
  run(@Param('id', ParseUUIDPipe) id: string, @Query() q: ReportRunQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.run(id, user, q.page, q.limit, q.search);
  }

  /**
   * A file of a December Camp report row (owner 2026-12-26): the uploaded parental form or the invitation letter, for
   * anyone who may view the report, when the report shows that column and the invitation is one of its rows. Audited.
   */
  @Get(':id/camp-files/:invitationId/:kind')
  @Authenticated()
  campFile(
    @Param('id', ParseUUIDPipe) id: string, @Param('invitationId', ParseUUIDPipe) invitationId: string, @Param('kind') kind: string,
    @CurrentUser() user: AuthUser, @Res() res: Response,
  ) {
    return this.reports.campFile(id, invitationId, kind, user, res);
  }

  /** Summary statistics: the row count and the counts by the source's summary fields (view level). */
  @Get(':id/summary')
  @Authenticated()
  summary(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.summary(id, user);
  }

  /** Every view, download and change of access, newest first (who may manage its access). */
  @Get(':id/access-log')
  @Authenticated()
  accessLog(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.accessLog(id, user);
  }

  /** Revoke one grant now (who may manage its access); kept for the history. Audited. */
  @Post(':id/grants/:grantId/revoke')
  @Authenticated()
  revokeGrant(@Param('id', ParseUUIDPipe) id: string, @Param('grantId', ParseUUIDPipe) grantId: string, @CurrentUser() user: AuthUser) {
    return this.reports.revokeGrant(id, grantId, user);
  }

  /** CSV, Excel or PDF, with ROF formatting (download level). */
  @Get(':id/export')
  @Authenticated()
  async export(@Param('id', ParseUUIDPipe) id: string, @Query() q: ReportExportQueryDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    await this.reports.export(id, q.format, user, res);
  }

  /** Who has access, with their levels (its creator or a builder). */
  @Get(':id/grants')
  @Authenticated()
  grants(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.reports.grants(id, user);
  }

  /** Replace who has access (its creator or a builder). Audited. */
  @Put(':id/grants')
  @Authenticated()
  setGrants(@Param('id', ParseUUIDPipe) id: string, @Body() body: SetReportGrantsDto, @CurrentUser() user: AuthUser) {
    return this.reports.setGrants(id, body.grants, user);
  }
}
