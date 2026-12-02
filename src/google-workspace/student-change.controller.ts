import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ApproveStudentChangeDto, RejectStudentChangeDto, StudentChangesQueryDto } from './google-workspace.dto.js';
import { StudentChangeService } from './student-change.service.js';

/**
 * Corrections of students' details and new students proposed in Google spreadsheets (Google Workspace stage 5; owner
 * decisions 4 and 5): the Administrators' approval queue. users.manage (Administrators and Super Administrators).
 */
@ApiTags('Admin · Student change requests')
@Controller('admin/student-change-requests')
export class StudentChangeController {
  constructor(private readonly changes: StudentChangeService) {}

  @Get()
  @RequirePermission('users.manage')
  list(@Query() q: StudentChangesQueryDto, @CurrentUser() user: AuthUser) {
    return this.changes.list(q, user);
  }

  /** Apply through the normal account services (a school change becomes an affiliation claim; a new student is invited). */
  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('users.manage')
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveStudentChangeDto, @CurrentUser() user: AuthUser) {
    return this.changes.decide(id, 'APPROVE', dto, user);
  }

  /** Reject with the reason; nothing changes. */
  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('users.manage')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectStudentChangeDto, @CurrentUser() user: AuthUser) {
    return this.changes.decide(id, 'REJECT', dto, user);
  }
}
