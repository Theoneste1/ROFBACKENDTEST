import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { RequirePermission } from '../../auth/decorators/require-permission.decorator.js';
import { Roles } from '../../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/auth-user.js';
import { Authenticated } from '../../common/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import {
  CreateAchievementDto, CreateCorrectionDto, ListCorrectionsQueryDto, ModerateProfileDto, ReviewCorrectionDto,
  SearchStudentsQueryDto, UpdateAchievementDto, UpdateMyProfileDto, WithdrawAchievementDto,
} from './student-profile.dto.js';
import { StudentProfilesService } from './student-profiles.service.js';

/**
 * Student public profiles (owner 2026-11-29): another student's profile (four sections, only what their settings allow),
 * the discoverable-student search, and a student's own settings, preview and correction requests. No messaging.
 */
@ApiTags('Students')
@Controller()
export class StudentProfilesController {
  constructor(private readonly profiles: StudentProfilesService) {}

  /** Discoverable students matching a username, a visible name or a visible school (students; at most 20). */
  @Get('students/search')
  @Roles('STUDENT')
  search(@Query() q: SearchStudentsQueryDto, @CurrentUser() user: AuthUser) {
    return this.profiles.search(user, q.q, q.programme);
  }

  /** A student's public profile as the caller may see it (Profile, Academic, Achievements, History). 404 if not allowed. */
  @Get('students/:id/profile')
  @Authenticated()
  profile(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.profiles.profile(id, user);
  }

  /** My own profile (everything) and my settings (students). */
  @Get('me/profile')
  @Roles('STUDENT')
  mine(@CurrentUser() user: AuthUser) {
    return this.profiles.mine(user);
  }

  /** Change my bio, who sees each part, and whether I can be found in the search (students; never official records). */
  @Put('me/profile')
  @Roles('STUDENT')
  update(@Body() dto: UpdateMyProfileDto, @CurrentUser() user: AuthUser) {
    return this.profiles.updateMine(user, dto);
  }

  /** My profile exactly as another student sees it (students). */
  @Get('me/profile/preview')
  @Roles('STUDENT')
  preview(@CurrentUser() user: AuthUser) {
    return this.profiles.preview(user);
  }

  /** Ask ROF to correct official information (students; at most 5 open requests). */
  @Post('me/profile/corrections')
  @Roles('STUDENT')
  requestCorrection(@Body() dto: CreateCorrectionDto, @CurrentUser() user: AuthUser) {
    return this.profiles.requestCorrection(user, dto);
  }

  /** My correction requests and ROF's answers (students). */
  @Get('me/profile/corrections')
  @Roles('STUDENT')
  myCorrections(@CurrentUser() user: AuthUser) {
    return this.profiles.myCorrections(user);
  }
}

/**
 * Official profile information, managed by ROF staff who manage accounts (users.manage: Administrators and Super
 * Administrators): achievements (draft, publish, correct, withdraw), correction requests, moderation and safeguarding.
 * Every change is audited with what it was before and after.
 */
@ApiTags('Admin · Student profiles')
@Controller('admin')
export class AdminStudentProfilesController {
  constructor(private readonly profiles: StudentProfilesService) {}

  /** A student's profile settings and every achievement (drafts and withdrawn included). */
  @Get('students/:id/profile')
  @RequirePermission('users.manage')
  view(@Param('id', ParseUUIDPipe) id: string) {
    return this.profiles.staffView(id);
  }

  /** Add an official achievement or milestone (a draft unless publish is true). */
  @Post('students/:id/achievements')
  @RequirePermission('users.manage')
  createAchievement(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateAchievementDto, @CurrentUser() user: AuthUser) {
    return this.profiles.createAchievement(id, dto, user);
  }

  /** Correct an achievement. */
  @Put('achievements/:id')
  @RequirePermission('users.manage')
  updateAchievement(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAchievementDto, @CurrentUser() user: AuthUser) {
    return this.profiles.updateAchievement(id, dto, user);
  }

  /** Publish an achievement (students then see it where the student's settings allow). */
  @Post('achievements/:id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('users.manage')
  publish(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.profiles.publishAchievement(id, user);
  }

  /** Withdraw a published achievement { reason } (kept, no longer shown). */
  @Post('achievements/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('users.manage')
  withdraw(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WithdrawAchievementDto, @CurrentUser() user: AuthUser) {
    return this.profiles.withdrawAchievement(id, dto.reason, user);
  }

  /** Students' correction requests (?status=OPEN|RESOLVED|REJECTED). */
  @Get('profile-corrections')
  @RequirePermission('users.manage')
  corrections(@Query() q: ListCorrectionsQueryDto) {
    return this.profiles.listCorrections(q.status);
  }

  /** Answer a correction request { status: RESOLVED|REJECTED, response }. */
  @Post('profile-corrections/:id/review')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('users.manage')
  review(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewCorrectionDto, @CurrentUser() user: AuthUser) {
    return this.profiles.reviewCorrection(id, dto, user);
  }

  /** Remove an inappropriate biography and/or lock / unlock the profile for safeguarding { clearBio?, lock?, reason }. */
  @Post('students/:id/profile/moderate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('users.manage')
  moderate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ModerateProfileDto, @CurrentUser() user: AuthUser) {
    return this.profiles.moderate(id, dto, user);
  }
}
