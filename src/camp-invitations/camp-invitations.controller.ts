import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min,
} from 'class-validator';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { AppError } from '../common/errors/app-error.js';
import { Public } from '../common/decorators/public.decorator.js';
import { CampInvitationsService } from './camp-invitations.service.js';

export class SaveCampTemplateDto {
  @IsString() @Length(1, 200) subject: string;
  @IsString() @Length(1, 20_000) body: string;
}

export class CampTemplatePreviewDto {
  @IsOptional() @IsUUID() campId?: string;
  @IsOptional() @IsUUID() disciplineId?: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @IsString() @MaxLength(20_000) body?: string;
}

export class SaveCampDto {
  @Type(() => Number) @IsInt() @Min(2024) @Max(2100) year: number;
  @IsString() @Length(1, 200) campName: string;
  @IsString() @Length(1, 200) campDates: string;
  @IsString() @Length(1, 300) venue: string;
  @IsString() @Length(1, 100) reportingDate: string;
  @IsString() @Length(1, 50) reportingTime: string;
  @IsDateString() confirmationDeadline: string;
  @IsOptional() @IsString() @MaxLength(40) @Matches(/^[A-Za-z0-9/_-]+$/) referencePrefix?: string;
}

export class GrantSenderDto {
  @IsUUID() userId: string;
  @IsString() @Length(3, 500) reason: string;
  @IsOptional() @IsDateString() expiresAt?: string;
}

export class CampQueryDto {
  @IsUUID() campId: string;
}

/** The list of students to tick (owner 2026-12-10): every active student, with filters, a page at a time. */
export class CandidateQueryDto {
  @IsUUID() campId: string;
  @IsOptional() @IsUUID() disciplineId?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsUUID() schoolId?: string;
  @IsOptional() @IsString() @MaxLength(100) district?: string;
  @IsOptional() @IsUUID() divisionId?: string;
  @IsOptional() @IsIn(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']) gradeLevel?: string;
  @IsOptional() @IsIn(['FEMALE', 'MALE']) gender?: string;
  /** Selected (or confirmed) on a test paper of the chosen subject (any subject when none is chosen). */
  @IsOptional() @IsIn(['yes', 'no']) selected?: 'yes' | 'no';
  /** Already invited to this camp. */
  @IsOptional() @IsIn(['yes', 'no']) invited?: 'yes' | 'no';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class StudentPreviewQueryDto {
  @IsUUID() campId: string;
  @IsUUID() disciplineId: string;
  @IsUUID() studentId: string;
}

export class SetStreamDto {
  @IsOptional() @IsString() @MaxLength(60) stream?: string | null;
}

export class SendCampInvitationsDto {
  @IsUUID() campId: string;
  /** The campers' subject (Mathematics, Physics or Computing). */
  @IsUUID() disciplineId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsUUID('all', { each: true }) studentIds: string[];
}

export class ResendCampInvitationDto {
  @IsString() @Length(3, 500) reason: string;
}

/**
 * The student's private link code. It travels in the request body, never in a URL (SEC-05: URLs end up in server and
 * proxy logs), as for the applicants' "more information" link.
 */
export class CampTokenDto {
  @IsString() @Length(1, 100) token: string;
}

/** POST /camp-invitations/respond/answer: the link code (body) and the answer. */
export class CampResponseDto extends CampTokenDto {
  @IsBoolean() attending: boolean;
  @IsOptional() @IsString() @MaxLength(10) arrivalDate?: string;
  @IsOptional() @IsString() @MaxLength(5) arrivalTime?: string;
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(120) guardianName?: string;
  @IsOptional() @IsString() @MaxLength(30) guardianPhone?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

const sendPdf = (res: Response, pdf: Uint8Array, fileName: string, inline = true) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${fileName.replace(/[^\w.-]/g, '-')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(pdf));
};

/**
 * Olympiad Camp Invitations (owner 2026-12-06), for staff. campInvitations.manage: the template, the letterhead, the
 * camp details and who may send. campInvitations.send: preview, send, follow, retry and resend. Nothing is sent
 * without a person pressing Send.
 */
@ApiTags('camp-invitations')
@Controller('admin/camp-invitations')
export class CampInvitationsController {
  constructor(private readonly service: CampInvitationsService) {}

  // ── campInvitations.manage ──
  @Get('template')
  @RequirePermission('campInvitations.manage')
  template() {
    return this.service.template();
  }

  @Put('template')
  @RequirePermission('campInvitations.manage')
  saveTemplate(@Body() body: SaveCampTemplateDto, @CurrentUser() user: AuthUser) {
    return this.service.saveTemplate(body.subject, body.body, user);
  }

  /** The template text back to the official default. */
  @Delete('template')
  @RequirePermission('campInvitations.manage')
  restoreTemplate(@CurrentUser() user: AuthUser) {
    return this.service.restoreTemplate(user);
  }

  /** A sample letter (PDF) of the saved template, or of a draft given in the body, for one subject. */
  @Post('template/preview')
  @RequirePermission('campInvitations.manage')
  async templatePreview(@Body() body: CampTemplatePreviewDto, @Res() res: Response) {
    sendPdf(res, await this.service.templatePreviewPdf({ campId: body.campId, disciplineId: body.disciplineId }, { subject: body.subject, body: body.body }), 'camp-invitation-sample.pdf');
  }

  @Get('letterhead')
  @RequirePermission('campInvitations.manage')
  async letterhead(@Res() res: Response) {
    sendPdf(res, await this.service.letterheadPdf(), 'letterhead.pdf');
  }

  /** A replacement letterhead: one PDF file ("file", multipart, one page, at most 2 MB). */
  @Put('letterhead')
  @RequirePermission('campInvitations.manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
  replaceLetterhead(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    if (!file) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_LETTERHEAD', 'Choose a one-page PDF file.');
    return this.service.replaceLetterhead(file.buffer, file.originalname, user);
  }

  /** Back to the official ROF letterhead. */
  @Delete('letterhead')
  @RequirePermission('campInvitations.manage')
  restoreLetterhead(@CurrentUser() user: AuthUser) {
    return this.service.restoreLetterhead(user);
  }

  @Get('camps')
  @RequirePermission('campInvitations.manage')
  camps() {
    return this.service.camps();
  }

  @Post('camps')
  @RequirePermission('campInvitations.manage')
  createCamp(@Body() body: SaveCampDto, @CurrentUser() user: AuthUser) {
    return this.service.createCamp(body, user);
  }

  @Put('camps/:campId')
  @RequirePermission('campInvitations.manage')
  saveCamp(@Param('campId', ParseUUIDPipe) campId: string, @Body() body: SaveCampDto, @CurrentUser() user: AuthUser) {
    return this.service.saveCamp(campId, body, user);
  }

  /** Only a camp nobody was invited to (409 CAMP_HAS_INVITATIONS otherwise). */
  @Delete('camps/:campId')
  @RequirePermission('campInvitations.manage')
  deleteCamp(@Param('campId', ParseUUIDPipe) campId: string, @CurrentUser() user: AuthUser) {
    return this.service.deleteCamp(campId, user);
  }

  @Get('senders')
  @RequirePermission('campInvitations.manage')
  senders() {
    return this.service.senders();
  }

  @Post('senders')
  @RequirePermission('campInvitations.manage')
  grantSender(@Body() body: GrantSenderDto, @CurrentUser() user: AuthUser) {
    return this.service.grantSender(body.userId, body.reason, body.expiresAt, user);
  }

  @Delete('senders/:overrideId')
  @RequirePermission('campInvitations.manage')
  revokeSender(@Param('overrideId', ParseUUIDPipe) overrideId: string, @CurrentUser() user: AuthUser) {
    return this.service.revokeSender(overrideId, user);
  }

  // ── campInvitations.send ──
  /** The subjects, each with its camp details (so a sender knows what the letters will say). */
  /** The camps and the subjects a sender chooses from. */
  @Get('options')
  @RequirePermission('campInvitations.send')
  options() {
    return this.service.options();
  }

  @Get('candidates')
  @RequirePermission('campInvitations.send')
  candidates(@Query() q: CandidateQueryDto) {
    return this.service.candidates(q);
  }

  @Get('preview')
  @RequirePermission('campInvitations.send')
  preview(@Query() q: StudentPreviewQueryDto) {
    return this.service.preview(q.campId, q.disciplineId, q.studentId);
  }

  @Get('preview.pdf')
  @RequirePermission('campInvitations.send')
  async previewPdf(@Query() q: StudentPreviewQueryDto, @Res() res: Response) {
    sendPdf(res, await this.service.previewPdf(q.campId, q.disciplineId, q.studentId), 'camp-invitation-preview.pdf');
  }

  @Post('send')
  @RequirePermission('campInvitations.send')
  send(@Body() body: SendCampInvitationsDto, @CurrentUser() user: AuthUser) {
    return this.service.send(body.campId, body.disciplineId, body.studentIds, user);
  }

  @Get('invitations')
  @RequirePermission('campInvitations.send')
  invitations(@Query() q: CampQueryDto) {
    return this.service.invitations(q.campId);
  }

  @Get('invitations.csv')
  @RequirePermission('campInvitations.send')
  async invitationsCsv(@Query() q: CampQueryDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="camp-invitations.csv"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(await this.service.invitationsCsv(q.campId, user));
  }

  @Get('invitations/:id/letter.pdf')
  @RequirePermission('campInvitations.send')
  async invitationPdf(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    sendPdf(res, await this.service.invitationPdf(id), 'camp-invitation.pdf');
  }

  /** Re-queue this invitation's failed e-mails only. */
  /** The camper's stream (group) at the camp (owner 2026-12-10). */
  @Patch('invitations/:id')
  @RequirePermission('campInvitations.send')
  setStream(@Param('id', ParseUUIDPipe) id: string, @Body() body: SetStreamDto, @CurrentUser() user: AuthUser) {
    return this.service.setStream(id, body.stream, user);
  }

  @Post('invitations/:id/retry')
  @RequirePermission('campInvitations.send')
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.service.retry(id, user);
  }

  /** Send again on purpose (a reason is required; a new private link replaces the old one). */
  @Post('invitations/:id/resend')
  @RequirePermission('campInvitations.send')
  resend(@Param('id', ParseUUIDPipe) id: string, @Body() body: ResendCampInvitationDto, @CurrentUser() user: AuthUser) {
    return this.service.resend(id, body.reason, user);
  }
}

/**
 * The student's private confirmation link (no sign-in): the invitation, the official letter (PDF) and the answer.
 * Only a well-formed link code is looked up, by its hash; answers are rate-limited.
 */
@ApiTags('camp-invitations')
@Controller('camp-invitations/respond')
export class CampInvitationResponseController {
  constructor(private readonly service: CampInvitationsService) {}

  /** The invitation behind a link code (in the body). */
  @Post('view')
  @HttpCode(200)
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  view(@Body() body: CampTokenDto) {
    return this.service.publicView(body.token);
  }

  /** The official letter (PDF) behind a link code (in the body). */
  @Post('letter')
  @HttpCode(200)
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async letter(@Body() body: CampTokenDto, @Res() res: Response) {
    const { pdf, fileName } = await this.service.publicPdf(body.token);
    sendPdf(res, pdf, fileName);
  }

  /** The student's answer (the link code in the body with it). */
  @Post('answer')
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  respond(@Body() body: CampResponseDto) {
    const { token, ...answer } = body;
    return this.service.respond(token, answer);
  }
}

/** POST /me/camp-invitations/:id/answer: the same answer as on the private link, without the code. */
export class CampAnswerDto {
  @IsBoolean() attending: boolean;
  @IsOptional() @IsString() @MaxLength(10) arrivalDate?: string;
  @IsOptional() @IsString() @MaxLength(5) arrivalTime?: string;
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(120) guardianName?: string;
  @IsOptional() @IsString() @MaxLength(30) guardianPhone?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

/**
 * The signed-in student's own camp invitations (owner 2026-12-10: "the kids should find the letter and the link to
 * confirm when they will arrive"): the list, the official letter (PDF) and the answer — the same rules and deadline as
 * the private link. Only the student's own invitations; another one is a 404.
 */
@ApiTags('camp-invitations')
@Controller('me/camp-invitations')
@Roles('STUDENT')
export class MyCampInvitationsController {
  constructor(private readonly service: CampInvitationsService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.service.mine(user.id);
  }

  @Get(':id/letter.pdf')
  async letter(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { pdf, fileName } = await this.service.minePdf(user.id, id);
    sendPdf(res, pdf, fileName);
  }

  @Post(':id/answer')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  answer(@Param('id', ParseUUIDPipe) id: string, @Body() body: CampAnswerDto, @CurrentUser() user: AuthUser) {
    return this.service.answerMine(user.id, id, body);
  }
}
