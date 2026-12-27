import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max,
  MaxLength, Min,
} from 'class-validator';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import { CampInvitationsService } from './camp-invitations.service.js';
import { CampLettersService } from './camp-letters.service.js';
import { CampNoticesService, MAX_ZIP_LETTERS } from './camp-notices.service.js';
import { CampPortalService } from './camp-portal.service.js';

// ── DTOs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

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
  /** The camp's subject (Mathematics, Physics or Computing); none = every subject. */
  @IsOptional() @IsUUID() disciplineId?: string | null;
  @IsString() @Length(1, 200) campDates: string;
  @IsString() @Length(1, 300) venue: string;
  @IsString() @Length(1, 100) reportingDate: string;
  @IsString() @MaxLength(50) reportingTime: string;
  @IsOptional() @IsIn(['EXACT_TIME', 'PERIODS']) arrivalMode?: 'EXACT_TIME' | 'PERIODS';
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsString({ each: true }) @MaxLength(100, { each: true }) arrivalPeriods?: string[];
  @IsOptional() @IsString() @MaxLength(200) departure?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) arrivalInstructions?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) additionalInstructions?: string | null;
  /** What the students bring (one item per bullet in the letter). */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(200, { each: true }) whatToBring?: string[];
  @IsDateString() confirmationDeadline: string;
  @IsOptional() @IsString() @MaxLength(40) @Matches(/^[A-Za-z0-9/_-]+$/) referencePrefix?: string;
  @IsOptional() @IsString() @MaxLength(120) signatoryName?: string | null;
  @IsOptional() @IsString() @MaxLength(120) signatoryTitle?: string | null;
}

export class GrantSenderDto {
  @IsUUID() userId: string;
  @IsString() @Length(3, 500) reason: string;
  @IsOptional() @IsDateString() expiresAt?: string;
  /** SEND (default): select, publish and follow; SELECT (owner 2026-12-27): select students only (Coaches too). */
  @IsOptional() @IsIn(['SEND', 'SELECT']) access?: 'SEND' | 'SELECT';
}

/** The list of students to select (every active student, with filters), a page at a time. */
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
  /** Already assigned to this camp. */
  @IsOptional() @IsIn(['yes', 'no']) assigned?: 'yes' | 'no';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class SchoolSearchDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class AssignDto {
  @IsUUID() campId: string;
  /** Required for a camp for every subject; a subject camp gives its own. */
  @IsOptional() @IsUUID() disciplineId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @IsUUID('all', { each: true }) studentIds: string[];
}

export class UpdateInvitationDto {
  @IsOptional() @IsString() @MaxLength(60) stream?: string | null;
  @IsOptional() @IsUUID() disciplineId?: string;
}

export class CampIdDto {
  @IsUUID() campId: string;
}

export class PublishDto {
  @IsUUID() campId: string;
  /** Only these assigned invitations (default: every assigned invitation of the camp). */
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID('all', { each: true }) invitationIds?: string[];
  /** The school e-mail recipients chosen: { [schoolId]: e-mail addresses } (the school's default ones otherwise). */
  @IsOptional() @IsObject() schoolRecipients?: Record<string, string[]>;
  /** E-mail the schools when the publication finishes (default true); false: notify them later (owner 2026-12-11). */
  @IsOptional() @IsBoolean() notifySchools?: boolean;
}

export class InvitationQueryDto {
  @IsOptional() @IsUUID() campId?: string;
  @IsOptional() @IsUUID() schoolId?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(['ASSIGNED', 'QUEUED', 'PUBLISHED']) status?: 'ASSIGNED' | 'QUEUED' | 'PUBLISHED';
  @IsOptional() @IsIn(['PENDING', 'ATTENDING', 'DECLINED']) response?: 'PENDING' | 'ATTENDING' | 'DECLINED';
  @IsOptional() @IsIn(['FAILED', 'PENDING', 'SENT', 'NONE']) delivery?: 'FAILED' | 'PENDING' | 'SENT' | 'NONE';
  /** The signed parental release form (owner 2026-12-12): uploaded, or not yet. */
  @IsOptional() @IsIn(['UPLOADED', 'MISSING']) parentalForm?: 'UPLOADED' | 'MISSING';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class DashboardQueryDto {
  @IsOptional() @IsUUID() campId?: string;
  @IsOptional() @IsUUID() schoolId?: string;
}

export class EmailsQueryDto {
  @IsOptional() @IsUUID() campId?: string;
  @IsOptional() @IsUUID() invitationId?: string;
}

export class RetryDto {
  @IsOptional() @IsUUID() campId?: string;
  @IsOptional() @IsUUID() schoolId?: string;
  @IsOptional() @IsUUID() invitationId?: string;
}

export class ReasonDto {
  @IsString() @Length(3, 500) reason: string;
}

/** Move an invitation to another camp (owner 2026-12-23), with a reason for the audit log. */
export class MoveInvitationDto {
  @IsUUID() campId: string;
  @IsString() @Length(3, 500) reason: string;
}

export class RemindStudentsDto {
  @IsUUID() campId: string;
  @IsOptional() @IsUUID() schoolId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID('all', { each: true }) invitationIds?: string[];
  /** Remind the students who will attend but have not uploaded their signed parental release form (owner 2026-12-12). */
  @IsOptional() @IsBoolean() missingForm?: boolean;
}

export class RemindSchoolsDto {
  @IsUUID() campId: string;
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @IsUUID('all', { each: true }) schoolIds?: string[];
}

/** The student's answer (and an administrator's correction). */
export class CampAnswerDto {
  @IsBoolean() attending: boolean;
  @IsOptional() @IsString() @MaxLength(10) arrivalDate?: string;
  @IsOptional() @IsString() @MaxLength(5) arrivalTime?: string;
  @IsOptional() @IsString() @MaxLength(100) arrivalPeriod?: string;
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(120) guardianName?: string;
  @IsOptional() @IsString() @MaxLength(30) guardianPhone?: string;
  @IsOptional() @IsString() @MaxLength(1000) declineReason?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

export class CorrectAnswerDto extends CampAnswerDto {
  @IsString() @Length(3, 500) reason: string;
}

export class SchoolCampQueryDto {
  @IsOptional() @IsUUID() campId?: string;
}

export class RecipientSearchDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

/** A notice (owner 2026-12-11): the sent invitations (chosen, or a whole camp) and who is told about them. */
export class NotifyDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID('all', { each: true }) invitationIds?: string[];
  @IsOptional() @IsUUID() campId?: string;
  /** Notify the students' schools (each only its own students, with the school's letter). */
  @IsOptional() @IsBoolean() schools?: boolean;
  /** Chosen school addresses: { [schoolId]: e-mail addresses } (the school's default ones otherwise). */
  @IsOptional() @IsObject() schoolRecipients?: Record<string, string[]>;
  /** LMS users (Teachers, Coaches, Head Coaches, ROF Staff, Administrators). */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) userIds?: string[];
  /** Any e-mail addresses. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(254, { each: true }) emails?: string[];
  @IsOptional() @IsString() @MaxLength(2000) message?: string;
  /** A new key per notice (the dialog makes it): a repeated submission with the same key sends nothing again. */
  @IsOptional() @IsUUID() requestKey?: string;
  /** Send an identical notice again on purpose (an identical one went out minutes ago). */
  @IsOptional() @IsBoolean() confirmRepeat?: boolean;
}

export class NoticesQueryDto {
  @IsOptional() @IsUUID() campId?: string;
}

export class LettersZipDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_ZIP_LETTERS) @IsUUID('all', { each: true }) invitationIds: string[];
}

export class SchoolLetterQueryDto {
  @IsUUID() schoolId: string;
  @IsOptional() @IsUUID() campId?: string;
}

const sendPdf = (res: Response, pdf: Uint8Array, fileName: string) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${fileName.replace(/[^\w.-]/g, '-')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(pdf));
};

// ── Staff ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * December Camp management (owner 2026-12-06/10/11), for staff. campInvitations.manage (Super Administrators and
 * Administrators): the camps, the letter text, corrections of answers, who may send. campInvitations.send (the same,
 * plus chosen ROF Staff and Head Coaches): select and assign students, review, preview, publish, follow, resend, retry,
 * remind, export. Nothing is sent without a person pressing Publish, Resend or Remind.
 */
@ApiTags('camp-invitations')
@Controller('admin/camp-invitations')
export class CampInvitationsController {
  constructor(
    private readonly service: CampInvitationsService, private readonly letters: CampLettersService, private readonly notices: CampNoticesService,
    private readonly portal: CampPortalService,
  ) {}

  @Get('template')
  @RequirePermission('campInvitations.manage')
  template() {
    return this.letters.template();
  }

  @Put('template')
  @RequirePermission('campInvitations.manage')
  saveTemplate(@Body() body: SaveCampTemplateDto, @CurrentUser() user: AuthUser) {
    return this.letters.saveTemplate(body.subject, body.body, user);
  }

  @Delete('template')
  @RequirePermission('campInvitations.manage')
  restoreTemplate(@CurrentUser() user: AuthUser) {
    return this.letters.restoreTemplate(user);
  }

  /** A sample letter (PDF) of the saved template or a draft, for a camp and a subject. */
  @Post('template/preview')
  @HttpCode(200)
  @RequirePermission('campInvitations.manage')
  async templatePreview(@Body() body: CampTemplatePreviewDto, @Res() res: Response) {
    sendPdf(res, await this.service.samplePdf(body.campId, body.disciplineId, { subject: body.subject, body: body.body }), 'camp-invitation-sample.pdf');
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

  /** Only a camp nobody is assigned to (409 CAMP_HAS_INVITATIONS otherwise). */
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
    return this.service.grantSender(body.userId, body.reason, body.expiresAt, user, body.access ?? 'SEND');
  }

  @Delete('senders/:overrideId')
  @RequirePermission('campInvitations.manage')
  revokeSender(@Param('overrideId', ParseUUIDPipe) overrideId: string, @CurrentUser() user: AuthUser) {
    return this.service.revokeSender(overrideId, user);
  }

  /** Correct a student's answer (audited: original and new values, who, when, why). */
  @Patch('invitations/:id/response')
  @RequirePermission('campInvitations.manage')
  correctResponse(@Param('id', ParseUUIDPipe) id: string, @Body() body: CorrectAnswerDto, @CurrentUser() user: AuthUser) {
    return this.service.correctResponse(id, body, user);
  }

  @Get('invitations/:id/corrections')
  @RequirePermission('campInvitations.send')
  corrections(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.corrections(id);
  }

  /** The camps, subjects and levels a sender chooses from. */
  @Get('options')
  @RequirePermission('campInvitations.select')
  options() {
    return this.service.options();
  }

  /** Schools with students, by name (the school filter). */
  @Get('schools')
  @RequirePermission('campInvitations.select')
  schools(@Query() q: SchoolSearchDto) {
    return this.service.schools(q.search ?? '');
  }

  @Get('candidates')
  @RequirePermission('campInvitations.select')
  candidates(@Query() q: CandidateQueryDto) {
    return this.service.candidates(q);
  }

  /** The ids of every student matching the filters (select all), at most 5,000. */
  @Get('candidates/ids')
  @RequirePermission('campInvitations.select')
  candidateIds(@Query() q: CandidateQueryDto) {
    return this.service.candidateIds(q);
  }

  /** Assign students to a camp (draft invitations: nothing is sent). */
  @Post('assignments')
  @RequirePermission('campInvitations.select')
  assign(@Body() body: AssignDto, @CurrentUser() user: AuthUser) {
    return this.service.assign(body.campId, body.disciplineId, body.studentIds, user);
  }

  /** Take a student out of a camp before publication. */
  @Delete('assignments/:id')
  @RequirePermission('campInvitations.select')
  unassign(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.service.unassign(id, user);
  }

  /** A camper's stream, and (before publication, camps for every subject) subject. */
  @Patch('invitations/:id')
  @RequirePermission('campInvitations.send')
  updateInvitation(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateInvitationDto, @CurrentUser() user: AuthUser) {
    return this.service.updateInvitation(id, body, user);
  }

  /** Before publishing: the assigned students by school, with the proposed school recipients and warnings. */
  @Get('review')
  @RequirePermission('campInvitations.send')
  review(@Query() q: CampIdDto) {
    return this.service.review(q.campId);
  }

  /** Publish (in the background): the students' e-mails, then one e-mail per school. */
  @Post('publish')
  @RequirePermission('campInvitations.send')
  publish(@Body() body: PublishDto, @CurrentUser() user: AuthUser) {
    return this.service.publish(body.campId, body.invitationIds, body.schoolRecipients, user, body.notifySchools ?? true);
  }

  @Get('publications/:id')
  @RequirePermission('campInvitations.send')
  publication(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.publication(id);
  }

  @Get('dashboard')
  @RequirePermission('campInvitations.send')
  dashboard(@Query() q: DashboardQueryDto) {
    return this.service.dashboard(q);
  }

  @Get('invitations')
  @RequirePermission('campInvitations.send')
  invitations(@Query() q: InvitationQueryDto) {
    return this.service.invitations(q);
  }

  @Get('invitations.csv')
  @RequirePermission('campInvitations.send')
  async invitationsCsv(@Query() q: InvitationQueryDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="camp-invitations.csv"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(await this.service.invitationsCsv(q, user));
  }

  /** The letter: the sent one once published, else the current draft. */
  @Get('invitations/:id/letter.pdf')
  @RequirePermission('campInvitations.send')
  async invitationPdf(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { pdf, fileName } = await this.service.letterPdf(id);
    sendPdf(res, pdf, fileName);
  }

  /** The signed parental release form the student uploaded (owner 2026-12-12); audited. */
  @Get('invitations/:id/parental-form')
  @RequirePermission('campInvitations.send')
  parentalForm(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.portal.staffConsent(user, id, res);
  }

  /** The communication history (a camp's or an invitation's e-mails and their delivery). */
  @Get('emails')
  @RequirePermission('campInvitations.send')
  emails(@Query() q: EmailsQueryDto) {
    return this.service.emails(q);
  }

  /** Re-queue the failed e-mails of a camp, a school or an invitation. */
  @Post('retry')
  @RequirePermission('campInvitations.send')
  retry(@Body() body: RetryDto, @CurrentUser() user: AuthUser) {
    return this.service.retry(body, user);
  }

  @Post('invitations/:id/move')
  @RequirePermission('campInvitations.send')
  moveInvitation(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveInvitationDto, @CurrentUser() user: AuthUser) {
    return this.service.moveInvitation(id, body, user);
  }

  @Post('invitations/:id/resend')
  @RequirePermission('campInvitations.send')
  resend(@Param('id', ParseUUIDPipe) id: string, @Body() body: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.service.resend(id, body.reason, user);
  }

  @Post('reminders/students')
  @RequirePermission('campInvitations.send')
  remindStudents(@Body() body: RemindStudentsDto, @CurrentUser() user: AuthUser) {
    return this.service.remindStudents(body, user);
  }

  @Post('reminders/schools')
  @RequirePermission('campInvitations.send')
  remindSchools(@Body() body: RemindSchoolsDto, @CurrentUser() user: AuthUser) {
    return this.service.remindSchools(body, user);
  }

  // ── Notices (owner 2026-12-11): tell chosen schools, LMS users and e-mail addresses, whenever chosen ─────────────

  /** The LMS users a notice may go to (Teachers, Coaches, Head Coaches, ROF Staff, Administrators; never students). */
  @Get('recipient-users')
  @RequirePermission('campInvitations.send')
  recipientUsers(@Query() q: RecipientSearchDto) {
    return this.notices.recipientUsers(q.search ?? '');
  }

  @Post('notify')
  @RequirePermission('campInvitations.send')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  notify(@Body() body: NotifyDto, @CurrentUser() user: AuthUser) {
    return this.notices.notify(body, user);
  }

  @Get('notices')
  @RequirePermission('campInvitations.send')
  noticeList(@Query() q: NoticesQueryDto) {
    return this.notices.notices(q);
  }

  /** Stop showing a notice's students to an LMS user (e-mails already sent stay sent). */
  @Post('notices/recipients/:recipientId/withdraw')
  @RequirePermission('campInvitations.send')
  withdrawNotice(@Param('recipientId', ParseUUIDPipe) recipientId: string, @CurrentUser() user: AuthUser) {
    return this.notices.withdraw(recipientId, user);
  }

  /** The chosen students' letters as one ZIP. */
  @Post('letters.zip')
  @HttpCode(200)
  @RequirePermission('campInvitations.send')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async lettersZip(@Body() body: LettersZipDto, @Res() res: Response) {
    const data = await this.notices.lettersZip(body.invitationIds);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="camp-letters.zip"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(data);
  }

  /** A school's letter about its sent invitations (what the school receives). */
  @Get('school-letter.pdf')
  @RequirePermission('campInvitations.send')
  async schoolLetter(@Query() q: SchoolLetterQueryDto, @Res() res: Response) {
    const { pdf, fileName } = await this.notices.schoolLetterPdf(q.schoolId, q.campId);
    sendPdf(res, pdf, fileName);
  }
}

// ── What was shared with me ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The students an administrator shared with the signed-in user in a notice (owner 2026-12-11): Teachers, Coaches,
 * Head Coaches, ROF Staff and Administrators. Only the notices to this user that are not withdrawn; never parents'
 * contacts. Another student's letter is a 404.
 */
@ApiTags('camp-invitations')
@Controller('me/shared-camp-invitations')
@Roles('TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN')
export class SharedCampInvitationsController {
  constructor(private readonly notices: CampNoticesService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.notices.mine(user);
  }

  @Get(':id/letter.pdf')
  async letter(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { pdf, fileName } = await this.notices.minePdf(user, id);
    sendPdf(res, pdf, fileName);
  }
}

// ── Students ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The signed-in student's own camp invitations (owner 2026-12-10/11): the list, one invitation, its letter (PDF) and
 * the answer. Only the student's own published invitations; another one is a 404.
 */
@ApiTags('camp-invitations')
@Controller('me/camp-invitations')
@Roles('STUDENT')
export class MyCampInvitationsController {
  constructor(private readonly portal: CampPortalService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.portal.mine(user.id);
  }

  @Get(':id')
  one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.portal.one(user.id, id);
  }

  @Get(':id/letter.pdf')
  async letter(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { pdf, fileName } = await this.portal.minePdf(user.id, id);
    sendPdf(res, pdf, fileName);
  }

  @Post(':id/answer')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  answer(@Param('id', ParseUUIDPipe) id: string, @Body() body: CampAnswerDto, @CurrentUser() user: AuthUser) {
    return this.portal.answer(user.id, id, body);
  }

  /** The Parental Release Form to print, with the student's name and the camp (owner 2026-12-12). */
  @Get(':id/parental-form-blank.pdf')
  async parentalFormBlank(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { pdf, fileName } = await this.portal.mineConsentBlank(user.id, id);
    sendPdf(res, pdf, fileName);
  }

  /** Upload the form the parent signed (field "file": a PDF or a photo, at most 10 MB); replaces an earlier upload. */
  @Post(':id/parental-form')
  @ApiConsumes('multipart/form-data')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', uploadOptions('CAMP_CONSENT_FORM', 1)))
  uploadParentalForm(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.portal.uploadConsent(user.id, id, file);
  }

  /** The student's own uploaded form. */
  @Get(':id/parental-form')
  parentalForm(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.portal.mineConsent(user.id, id, res);
  }
}

// ── School representatives ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The school representatives' view (owner 2026-12-11, §6): Teachers with an active assignment to the school see that
 * school's selected students, letters, camps, answers and expected arrivals, and may remind students who have not
 * answered. Read only; never another school's students (checked by the service on every request).
 */
@ApiTags('camp-invitations')
@Controller('school/camp-invitations')
@Roles('TEACHER')
export class SchoolCampInvitationsController {
  constructor(private readonly portal: CampPortalService) {}

  @Get()
  list(@Query() q: SchoolCampQueryDto, @CurrentUser() user: AuthUser) {
    return this.portal.school(user, q);
  }

  @Get(':id/letter.pdf')
  async letter(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { pdf, fileName } = await this.portal.schoolPdf(user, id);
    sendPdf(res, pdf, fileName);
  }

  /** A student's signed parental release form (owner 2026-12-12: the school may open its own students' forms). */
  @Get(':id/parental-form')
  parentalForm(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.portal.schoolConsent(user, id, res);
  }

  @Post('remind')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  remind(@Body() body: CampIdDto, @CurrentUser() user: AuthUser) {
    return this.portal.schoolRemind(user, body.campId);
  }
}
