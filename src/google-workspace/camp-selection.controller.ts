import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { CampSelectionService } from './camp-selection.service.js';
import { CampSelectionDto } from './google-workspace.dto.js';

/**
 * The six-stage camp selection and remarks of one paper in the LMS (owner decision 3, 2026-12-01). tests.viewResults;
 * the service admits Administrators for every paper and a Head Coach for the subjects they head (the same reach as
 * Suspected to Cheat / Coming to Camp). Never changes a mark. Available with or without Google Workspace.
 */
@ApiTags('Admin · Camp selection')
@Controller('admin/camp-selection')
export class CampSelectionController {
  constructor(private readonly camp: CampSelectionService) {}

  @Get(':submissionId')
  @RequirePermission('tests.viewResults')
  view(@Param('submissionId', ParseUUIDPipe) submissionId: string, @CurrentUser() user: AuthUser) {
    return this.camp.view(submissionId, user);
  }

  /** Change it (optionally only if still at expectedVersion); audited; spreadsheets show it at their next synchronisation. */
  @Put(':submissionId')
  @RequirePermission('tests.viewResults')
  update(@Param('submissionId', ParseUUIDPipe) submissionId: string, @Body() dto: CampSelectionDto, @CurrentUser() user: AuthUser) {
    return this.camp.update(submissionId, dto, user);
  }
}
