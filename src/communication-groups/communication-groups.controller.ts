import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min,
} from 'class-validator';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import type { Role } from '../generated/prisma/client.js';
import { CommunicationGroupsService } from './communication-groups.service.js';
import {
  EMAIL_BODY_MAX, EMAIL_BODY_MIN, EMAIL_SUBJECT_MAX, EMAIL_SUBJECT_MIN, GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, MAX_ADD_AT_ONCE,
  MAX_EMAIL_ATTACHMENTS, MAX_MESSAGE_ATTACHMENTS, MESSAGE_MAX, REPORT_REASON_MAX,
} from './communication-groups.rules.js';
import { GroupDiscussionsService } from './group-discussions.service.js';
import { GroupEmailsService } from './group-emails.service.js';

const GROUP_ROLES = ['MEMBER', 'MODERATOR', 'ADMIN'] as const;
const toBool = ({ value }: { value: unknown }) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : value);
/** Every LMS role: a group decides who is in it (the service checks membership on every request). */
const EVERY_ROLE: Role[] = ['STUDENT', 'TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN'];

// ── DTOs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export class CreateGroupDto {
  @IsString() @Length(2, GROUP_NAME_MAX) name: string;
  @IsOptional() @IsString() @MaxLength(GROUP_DESCRIPTION_MAX) description?: string | null;
  @IsOptional() @IsIn(['ALL_MEMBERS', 'ADMINS_ONLY']) postingPolicy?: 'ALL_MEMBERS' | 'ADMINS_ONLY';
  /** Whether the group's administrators may e-mail the group (default true). */
  @IsOptional() @IsBoolean() adminsCanEmail?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_ADD_AT_ONCE) @IsUUID('all', { each: true }) memberIds?: string[];
  /** Members who become the group's administrators. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) adminIds?: string[];
  /** The creator joins as an administrator (default true); false needs at least one other administrator. */
  @IsOptional() @IsBoolean() joinAsAdmin?: boolean;
}

export class UpdateGroupDto {
  @IsOptional() @IsString() @Length(2, GROUP_NAME_MAX) name?: string;
  @IsOptional() @IsString() @MaxLength(GROUP_DESCRIPTION_MAX) description?: string | null;
  @IsOptional() @IsIn(['ALL_MEMBERS', 'ADMINS_ONLY']) postingPolicy?: 'ALL_MEMBERS' | 'ADMINS_ONLY';
  @IsOptional() @IsBoolean() adminsCanEmail?: boolean;
  /** The version read (a concurrent change is refused instead of overwritten). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedVersion?: number;
}

class PageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class ListGroupsQueryDto extends PageDto {
  @IsOptional() @IsIn(['mine', 'managed', 'all']) scope?: 'mine' | 'managed' | 'all';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() archived?: boolean;
}

export class MembersQueryDto extends PageDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(GROUP_ROLES) role?: 'MEMBER' | 'MODERATOR' | 'ADMIN';
}

export class CandidatesQueryDto extends PageDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(EVERY_ROLE) role?: string;
  @IsOptional() @IsUUID() schoolId?: string;
}

export class AddMembersDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_ADD_AT_ONCE) @IsUUID('all', { each: true }) userIds: string[];
  @IsOptional() @IsIn(GROUP_ROLES) role?: 'MEMBER' | 'MODERATOR' | 'ADMIN';
}

export class ImportMembersDto {
  @IsIn(['CAMP', 'COMPETITION']) source: 'CAMP' | 'COMPETITION';
  @IsOptional() @IsUUID() campId?: string;
  /** A camp's invitations by answer (none: every invitation of the camp). */
  @IsOptional() @IsIn(['ATTENDING', 'PENDING', 'DECLINED']) response?: 'ATTENDING' | 'PENDING' | 'DECLINED';
  @IsOptional() @IsUUID() editionId?: string;
}

export class MemberRoleDto {
  @IsIn(GROUP_ROLES) role: 'MEMBER' | 'MODERATOR' | 'ADMIN';
}

export class MessagesQueryDto extends PageDto {
  @IsOptional() @IsIn(['all', 'announcements', 'pinned']) view?: 'all' | 'announcements' | 'pinned';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class PostMessageDto {
  @IsString() @Length(1, MESSAGE_MAX + 100) body: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsBoolean() isAnnouncement?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_MESSAGE_ATTACHMENTS) @IsUUID('all', { each: true }) attachmentIds?: string[];
}

export class EditMessageDto {
  @IsString() @Length(1, MESSAGE_MAX + 100) body: string;
}

export class ReportMessageDto {
  @IsString() @Length(3, REPORT_REASON_MAX) reason: string;
}

export class ReportsQueryDto extends PageDto {
  @IsOptional() @IsIn(['OPEN', 'RESOLVED']) status?: 'OPEN' | 'RESOLVED';
}

export class ResolveReportDto {
  @IsOptional() @IsBoolean() hideMessage?: boolean;
  @IsOptional() @IsString() @MaxLength(REPORT_REASON_MAX) note?: string;
}

export class SendGroupEmailDto {
  /** A new key per sending (the page makes it): the same key never sends twice. */
  @IsString() @Length(8, 128) idempotencyKey: string;
  @IsString() @Length(EMAIL_SUBJECT_MIN, EMAIL_SUBJECT_MAX) subject: string;
  @IsString() @Length(EMAIL_BODY_MIN, EMAIL_BODY_MAX) body: string;
  /** Chosen members only (none: every member). */
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_ADD_AT_ONCE) @IsUUID('all', { each: true }) recipientUserIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_EMAIL_ATTACHMENTS) @IsUUID('all', { each: true }) attachmentIds?: string[];
}

export class EmailDetailQueryDto extends PageDto {
  @IsOptional() @IsIn(['PENDING', 'SENT', 'FAILED']) status?: 'PENDING' | 'SENT' | 'FAILED';
}

// ── Administrators (communicationGroups.manage) ───────────────────────────────────────────────────────────────────

/**
 * Communication Groups administration (owner 2026-12-13): create, archive and restore groups, find people to add and
 * the camps and competitions to add them from. communicationGroups.manage: Administrators and Super Administrators.
 */
@ApiTags('communication-groups')
@Controller('admin/communication-groups')
export class AdminCommunicationGroupsController {
  constructor(private readonly groups: CommunicationGroupsService) {}

  @Post()
  @RequirePermission('communicationGroups.manage')
  create(@Body() body: CreateGroupDto, @CurrentUser() user: AuthUser) {
    return this.groups.create(body, user);
  }

  /** People to add to a new group (active LMS users by name, username, role or school). */
  @Get('people')
  @RequirePermission('communicationGroups.manage')
  people(@Query() q: CandidatesQueryDto, @CurrentUser() user: AuthUser) {
    return this.groups.searchPeople(q, user);
  }

  /** The camps and competition editions members can be added from. */
  @Get('sources')
  @RequirePermission('communicationGroups.manage')
  sources(@CurrentUser() user: AuthUser) {
    return this.groups.sources(user);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission('communicationGroups.manage')
  archive(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.groups.setArchived(id, true, user);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermission('communicationGroups.manage')
  restore(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.groups.setArchived(id, false, user);
  }
}

// ── Every signed-in member ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A group, for its members (and administrators holding communicationGroups.manage): overview, members and their
 * pictures, discussions, announcements, reports, and — for the group's administrators — settings, members, e-mails.
 * Every request checks the caller's membership and group role in the service; anyone else gets a 404.
 */
@ApiTags('communication-groups')
@Controller('communication-groups')
export class CommunicationGroupsController {
  constructor(
    private readonly groups: CommunicationGroupsService,
    private readonly discussions: GroupDiscussionsService,
    private readonly emails: GroupEmailsService,
  ) {}

  /** My groups (default), the groups I manage, or every group (communicationGroups.manage). */
  @Get()
  @Roles(...EVERY_ROLE)
  list(@Query() q: ListGroupsQueryDto, @CurrentUser() user: AuthUser) {
    return this.groups.list(q, user);
  }

  @Get(':id')
  @Roles(...EVERY_ROLE)
  overview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.groups.overview(id, user);
  }

  @Patch(':id')
  @Roles(...EVERY_ROLE)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateGroupDto, @CurrentUser() user: AuthUser) {
    return this.groups.update(id, body, user);
  }

  @Get(':id/picture')
  @Roles(...EVERY_ROLE)
  picture(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.groups.sendPicture(id, user, res);
  }

  /** The group's picture (field "file": JPEG, PNG or WebP, at most 2 MB). */
  @Put(':id/picture')
  @Roles(...EVERY_ROLE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('GROUP_PICTURE', 1)))
  setPicture(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.groups.setPicture(id, file, user);
  }

  @Delete(':id/picture')
  @Roles(...EVERY_ROLE)
  removePicture(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.groups.removePicture(id, user);
  }

  // Members

  @Get(':id/members')
  @Roles(...EVERY_ROLE)
  members(@Param('id', ParseUUIDPipe) id: string, @Query() q: MembersQueryDto, @CurrentUser() user: AuthUser) {
    return this.groups.members(id, q, user);
  }

  /** A member's profile picture, for the other members of the group. */
  @Get(':id/members/:userId/avatar')
  @Roles(...EVERY_ROLE)
  memberAvatar(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.groups.sendMemberAvatar(id, userId, user, res);
  }

  /** People who could be added (the group's administrators). */
  @Get(':id/candidates')
  @Roles(...EVERY_ROLE)
  candidates(@Param('id', ParseUUIDPipe) id: string, @Query() q: CandidatesQueryDto, @CurrentUser() user: AuthUser) {
    return this.groups.candidates(id, q, user);
  }

  @Post(':id/members')
  @Roles(...EVERY_ROLE)
  addMembers(@Param('id', ParseUUIDPipe) id: string, @Body() body: AddMembersDto, @CurrentUser() user: AuthUser) {
    return this.groups.addMembers(id, body, user);
  }

  /** Add members from a camp's invitations or a competition's registered schools (communicationGroups.manage). */
  @Post(':id/members/import')
  @Roles(...EVERY_ROLE)
  importMembers(@Param('id', ParseUUIDPipe) id: string, @Body() body: ImportMembersDto, @CurrentUser() user: AuthUser) {
    return this.groups.importMembers(id, body, user);
  }

  @Patch(':id/members/:userId')
  @Roles(...EVERY_ROLE)
  setRole(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: MemberRoleDto, @CurrentUser() user: AuthUser) {
    return this.groups.setRole(id, userId, body.role, user);
  }

  /** Remove a member (or leave the group: one's own id). */
  @Delete(':id/members/:userId')
  @Roles(...EVERY_ROLE)
  removeMember(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() user: AuthUser) {
    return this.groups.removeMember(id, userId, user);
  }

  // Discussions

  @Get(':id/messages')
  @Roles(...EVERY_ROLE)
  messages(@Param('id', ParseUUIDPipe) id: string, @Query() q: MessagesQueryDto, @CurrentUser() user: AuthUser) {
    return this.discussions.list(id, q, user);
  }

  @Post(':id/messages')
  @Roles(...EVERY_ROLE)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  post(@Param('id', ParseUUIDPipe) id: string, @Body() body: PostMessageDto, @CurrentUser() user: AuthUser) {
    return this.discussions.post(id, body, user);
  }

  @Get(':id/messages/:messageId/replies')
  @Roles(...EVERY_ROLE)
  replies(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Query() q: PageDto, @CurrentUser() user: AuthUser) {
    return this.discussions.replies(id, messageId, q, user);
  }

  @Patch(':id/messages/:messageId')
  @Roles(...EVERY_ROLE)
  edit(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Body() body: EditMessageDto, @CurrentUser() user: AuthUser) {
    return this.discussions.edit(id, messageId, body.body, user);
  }

  @Delete(':id/messages/:messageId')
  @Roles(...EVERY_ROLE)
  remove(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.remove(id, messageId, user);
  }

  @Put(':id/messages/:messageId/pin')
  @Roles(...EVERY_ROLE)
  pin(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.pin(id, messageId, true, user);
  }

  @Delete(':id/messages/:messageId/pin')
  @Roles(...EVERY_ROLE)
  unpin(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.pin(id, messageId, false, user);
  }

  @Put(':id/messages/:messageId/hidden')
  @Roles(...EVERY_ROLE)
  hide(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.hide(id, messageId, true, user);
  }

  @Delete(':id/messages/:messageId/hidden')
  @Roles(...EVERY_ROLE)
  unhide(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.hide(id, messageId, false, user);
  }

  @Post(':id/messages/:messageId/report')
  @Roles(...EVERY_ROLE)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  report(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Body() body: ReportMessageDto, @CurrentUser() user: AuthUser) {
    return this.discussions.report(id, messageId, body.reason, user);
  }

  @Get(':id/messages/:messageId/attachments/:attachmentId')
  @Roles(...EVERY_ROLE)
  attachment(
    @Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @CurrentUser() user: AuthUser, @Res() res: Response,
  ) {
    return this.discussions.sendAttachment(id, messageId, attachmentId, user, res);
  }

  /** Upload a file to share in a message (field "file": PDF, Word, PowerPoint or a picture, at most 10 MB). */
  @Post(':id/attachments')
  @Roles(...EVERY_ROLE)
  @ApiConsumes('multipart/form-data')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', uploadOptions('GROUP_ATTACHMENT', 1)))
  upload(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.discussions.upload(id, file, user);
  }

  @Get(':id/reports')
  @Roles(...EVERY_ROLE)
  reports(@Param('id', ParseUUIDPipe) id: string, @Query() q: ReportsQueryDto, @CurrentUser() user: AuthUser) {
    return this.discussions.reports(id, q, user);
  }

  @Post(':id/reports/:reportId/resolve')
  @HttpCode(200)
  @Roles(...EVERY_ROLE)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Param('reportId', ParseUUIDPipe) reportId: string, @Body() body: ResolveReportDto, @CurrentUser() user: AuthUser) {
    return this.discussions.resolve(id, reportId, body, user);
  }

  // E-mails

  @Get(':id/emails')
  @Roles(...EVERY_ROLE)
  emailHistory(@Param('id', ParseUUIDPipe) id: string, @Query() q: PageDto, @CurrentUser() user: AuthUser) {
    return this.emails.history(id, q, user);
  }

  /** E-mail every member (or the chosen ones): one e-mail per person through the outbox; never twice for one key. */
  @Post(':id/emails')
  @Roles(...EVERY_ROLE)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  sendEmail(@Param('id', ParseUUIDPipe) id: string, @Body() body: SendGroupEmailDto, @CurrentUser() user: AuthUser) {
    return this.emails.send(id, body, user);
  }

  @Get(':id/emails/:emailId')
  @Roles(...EVERY_ROLE)
  emailDetail(@Param('id', ParseUUIDPipe) id: string, @Param('emailId', ParseUUIDPipe) emailId: string, @Query() q: EmailDetailQueryDto, @CurrentUser() user: AuthUser) {
    return this.emails.detail(id, emailId, q, user);
  }

  @Post(':id/emails/:emailId/retry')
  @HttpCode(200)
  @Roles(...EVERY_ROLE)
  retryEmail(@Param('id', ParseUUIDPipe) id: string, @Param('emailId', ParseUUIDPipe) emailId: string, @CurrentUser() user: AuthUser) {
    return this.emails.retry(id, emailId, user);
  }

  /** Upload a document for a group e-mail (field "file"; the e-mail attachment rules). */
  @Post(':id/email-attachments')
  @Roles(...EVERY_ROLE)
  @ApiConsumes('multipart/form-data')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', uploadOptions('EMAIL_ATTACHMENT', 1)))
  uploadEmailAttachment(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.emails.upload(id, file, user);
  }
}
