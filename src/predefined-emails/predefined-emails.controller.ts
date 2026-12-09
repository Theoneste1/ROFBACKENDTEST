import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Put, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import {
  CreatePredefinedEmailDto, GrantPredefinedEmailSenderDto, PredefinedEmailPageDto, PredefinedEmailSchoolsDto, PredefinedEmailSearchDto,
  PredefinedEmailSignatureDto, PreviewPredefinedEmailDto, SendPredefinedEmailDto, UpdatePredefinedEmailDto,
} from './predefined-emails.dto.js';
import { GROUPS_PERMISSION, GROUP_KEYS, PredefinedEmailsService, type GroupKey } from './predefined-emails.service.js';

/**
 * Predefined e-mails (owner 2026-12-09), for Administrators (email.bulkSend): write them, attach documents, and
 * choose who may send them (emails.sendPredefined, one person at a time).
 */
@ApiTags('predefined-emails')
@Controller('admin/predefined-emails')
export class AdminPredefinedEmailsController {
  constructor(private readonly service: PredefinedEmailsService) {}

  @Get()
  @RequirePermission('email.bulkSend')
  list() {
    return this.service.list(false);
  }

  @Post()
  @RequirePermission('email.bulkSend')
  create(@Body() body: CreatePredefinedEmailDto, @CurrentUser() user: AuthUser) {
    return this.service.create(body, user);
  }

  /** Owner 2026-12-09: the signature at the end of every predefined e-mail. */
  @Get('signature')
  @RequirePermission('email.bulkSend')
  signature() {
    return this.service.signature();
  }

  @Put('signature')
  @RequirePermission('email.bulkSend')
  setSignature(@Body() body: PredefinedEmailSignatureDto, @CurrentUser() user: AuthUser) {
    return this.service.setSignature(body.signature, user);
  }

  @Get('senders')
  @RequirePermission('email.bulkSend')
  senders() {
    return this.service.senders();
  }

  @Get('sender-candidates')
  @RequirePermission('email.bulkSend')
  senderCandidates(@Query() q: PredefinedEmailSearchDto) {
    return this.service.senderCandidates(q.q ?? '');
  }

  @Post('senders')
  @RequirePermission('email.bulkSend')
  grantSender(@Body() body: GrantPredefinedEmailSenderDto, @CurrentUser() user: AuthUser) {
    return this.service.grantSender(body.userId, body.reason, body.expiresAt, user);
  }

  @Delete('senders/:overrideId')
  @RequirePermission('email.bulkSend')
  revokeSender(@Param('overrideId', ParseUUIDPipe) overrideId: string, @CurrentUser() user: AuthUser) {
    return this.service.revokeSender(overrideId, user);
  }

  /** Owner 2026-12-09: who may e-mail whole groups (emails.sendToGroups), one person at a time. */
  @Get('group-senders')
  @RequirePermission('email.bulkSend')
  groupSenders() {
    return this.service.senders(GROUPS_PERMISSION);
  }

  @Post('group-senders')
  @RequirePermission('email.bulkSend')
  grantGroupSender(@Body() body: GrantPredefinedEmailSenderDto, @CurrentUser() user: AuthUser) {
    return this.service.grantSender(body.userId, body.reason, body.expiresAt, user, GROUPS_PERMISSION);
  }

  @Delete('group-senders/:overrideId')
  @RequirePermission('email.bulkSend')
  revokeGroupSender(@Param('overrideId', ParseUUIDPipe) overrideId: string, @CurrentUser() user: AuthUser) {
    return this.service.revokeSender(overrideId, user, GROUPS_PERMISSION);
  }

  @Patch(':id')
  @RequirePermission('email.bulkSend')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdatePredefinedEmailDto, @CurrentUser() user: AuthUser) {
    return this.service.update(id, body, user);
  }

  /** A document attached to the e-mail ("file", multipart): PDF, Word, PowerPoint or an image, at most 10 MB; 10 per e-mail. */
  @Post(':id/attachments')
  @RequirePermission('email.bulkSend')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('EMAIL_ATTACHMENT')))
  addAttachment(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.service.addAttachment(id, file, user);
  }

  @Delete(':id/attachments/:attachmentId')
  @RequirePermission('email.bulkSend')
  removeAttachment(@Param('id', ParseUUIDPipe) id: string, @Param('attachmentId', ParseUUIDPipe) attachmentId: string, @CurrentUser() user: AuthUser) {
    return this.service.removeAttachment(id, attachmentId, user);
  }
}

/**
 * Sending predefined e-mails (emails.sendPredefined): Administrators, and each Coach, Head Coach, ROF Staff or Teacher
 * an Administrator chose. The sender sees every address before sending and can remove or add any.
 */
@ApiTags('predefined-emails')
@Controller('predefined-emails')
export class PredefinedEmailsController {
  constructor(private readonly service: PredefinedEmailsService) {}

  @Get()
  @RequirePermission('emails.sendPredefined')
  list() {
    return this.service.list(true);
  }

  /** What recipients get (subject, HTML, text) for a subject and body — senders and Administrators editing. */
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('emails.sendPredefined')
  preview(@Body() body: PreviewPredefinedEmailDto) {
    return this.service.preview(body.subject, body.body, body.signature);
  }

  @Get('schools')
  @RequirePermission('emails.sendPredefined')
  schools(@Query() q: PredefinedEmailSchoolsDto) {
    return this.service.schools(q);
  }

  @Get('schools/:schoolId/addresses')
  @RequirePermission('emails.sendPredefined')
  schoolAddresses(@Param('schoolId', ParseUUIDPipe) schoolId: string) {
    return this.service.schoolAddresses(schoolId);
  }

  /** Owner 2026-12-09: the groups (everyone, students by level, staff, schools, news subscribers) with their sizes. */
  @Get('groups')
  @RequirePermission('emails.sendToGroups')
  groups() {
    return this.service.groups();
  }

  /** One group's addresses (once each), to add to the final list the sender reviews. */
  @Get('groups/:key/addresses')
  @RequirePermission('emails.sendToGroups')
  group(@Param('key', new ParseEnumPipe(Object.fromEntries(GROUP_KEYS.map((k) => [k, k])))) key: GroupKey) {
    return this.service.group(key);
  }

  @Get('people')
  @RequirePermission('emails.sendPredefined')
  people(@Query() q: PredefinedEmailSearchDto) {
    return this.service.people(q.q ?? '');
  }

  /** An extra document for one sending ("file", multipart; same rules as the e-mail's own documents). */
  @Post('attachments')
  @RequirePermission('emails.sendPredefined')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('EMAIL_ATTACHMENT')))
  uploadExtra(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.service.uploadExtra(file, user);
  }

  @Get('sendings')
  @RequirePermission('emails.sendPredefined')
  sendings(@Query() q: PredefinedEmailPageDto, @CurrentUser() user: AuthUser) {
    return this.service.sendings(user, q);
  }

  @Get('sendings/:id')
  @RequirePermission('emails.sendPredefined')
  sending(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.service.sendingDetail(id, user);
  }

  @Get(':id/attachments/:attachmentId')
  @RequirePermission('emails.sendPredefined')
  attachment(
    @Param('id', ParseUUIDPipe) id: string, @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Query('inline') inline: string | undefined, @CurrentUser() user: AuthUser, @Res() res: Response,
  ) {
    return this.service.sendAttachment(id, attachmentId, user, res, inline === '1' || inline === 'true');
  }

  /** Queue the e-mail to the chosen addresses (once each). The same idempotencyKey returns the same sending. */
  @Post(':id/send')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermission('emails.sendPredefined')
  send(@Param('id', ParseUUIDPipe) id: string, @Body() body: SendPredefinedEmailDto, @CurrentUser() user: AuthUser) {
    return this.service.send(id, body, user);
  }
}
