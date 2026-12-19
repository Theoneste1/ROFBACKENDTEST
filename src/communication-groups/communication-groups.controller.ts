import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import {
  AddMembersDto, CandidatesQueryDto, CreateGroupDto, EVERY_ROLE, EditGroupPollDto, EditMessageDto, EmailDetailQueryDto, GroupPollVoteDto, ImportMembersDto,
  ListGroupsQueryDto, MemberRoleDto, MembersQueryDto, MessagesQueryDto, PageDto, PostMessageDto, ReportMessageDto, ReportsQueryDto, ResolveGroupReportDto,
  SendGroupEmailDto, UpdateGroupDto,
} from './communication-groups.dto.js';
import { REACTION_TYPES, type ReactionType } from './communication-groups.rules.js';
import { CommunicationGroupsService } from './communication-groups.service.js';
import { GroupDiscussionsService } from './group-discussions.service.js';
import { GroupEmailsService } from './group-emails.service.js';

/** The reaction kinds as an enum object (ParseEnumPipe). */
const REACTION_KINDS = Object.fromEntries(REACTION_TYPES.map((t) => [t, t])) as Record<ReactionType, ReactionType>;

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

  /** A member's card (click a username): what the viewer may see of that member. */
  @Get(':id/members/:userId/card')
  @Roles(...EVERY_ROLE)
  memberCard(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.memberCard(id, userId, user);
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

  // Group chat (owner 2026-12-19): reactions and choice questions

  @Put(':id/messages/:messageId/reactions/:type')
  @Roles(...EVERY_ROLE)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  react(
    @Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Param('type', new ParseEnumPipe(REACTION_KINDS)) type: ReactionType,
    @CurrentUser() user: AuthUser,
  ) {
    return this.discussions.react(id, messageId, type, true, user);
  }

  @Delete(':id/messages/:messageId/reactions/:type')
  @Roles(...EVERY_ROLE)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  unreact(
    @Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Param('type', new ParseEnumPipe(REACTION_KINDS)) type: ReactionType,
    @CurrentUser() user: AuthUser,
  ) {
    return this.discussions.react(id, messageId, type, false, user);
  }

  /** Answer a topic's choice question (replaces one's earlier answer). */
  @Put(':id/messages/:messageId/poll/vote')
  @Roles(...EVERY_ROLE)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  vote(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Body() body: GroupPollVoteDto, @CurrentUser() user: AuthUser) {
    return this.discussions.vote(id, messageId, body.optionIds, user);
  }

  @Delete(':id/messages/:messageId/poll/vote')
  @Roles(...EVERY_ROLE)
  unvote(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.unvote(id, messageId, user);
  }

  /** Change a choice question (its author or a moderator; the wording and options only while nobody has answered). */
  @Patch(':id/messages/:messageId/poll')
  @Roles(...EVERY_ROLE)
  editPoll(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Body() body: EditGroupPollDto, @CurrentUser() user: AuthUser) {
    return this.discussions.editPoll(id, messageId, body, user);
  }

  @Post(':id/messages/:messageId/poll/close')
  @Roles(...EVERY_ROLE)
  @HttpCode(200)
  closePoll(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.closePoll(id, messageId, user);
  }

  /** Who chose what (the question's author, the group's moderators and administrators, LMS managers). */
  @Get(':id/messages/:messageId/poll/voters')
  @Roles(...EVERY_ROLE)
  pollVoters(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    return this.discussions.voters(id, messageId, user);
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
  resolve(@Param('id', ParseUUIDPipe) id: string, @Param('reportId', ParseUUIDPipe) reportId: string, @Body() body: ResolveGroupReportDto, @CurrentUser() user: AuthUser) {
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
