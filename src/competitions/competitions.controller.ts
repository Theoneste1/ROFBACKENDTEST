import {
  Body, Controller, Delete, Get, Header, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile,
  UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { AppError } from '../common/errors/app-error.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import {
  AdminCompetitionResourceListDto, ChangeCompetitionRegistrationStatusDto, CheckRegistrationQueryDto, CompetitionRegistrationBodyDoc,
  CompetitionRegistrationCorrectionDoc, CompetitionRegistrationExportDto, CompetitionRegistrationListDto, CompetitionResourceFiltersDto,
  CompetitionResourceListDto, CompetitionStatsQueryDto, CreateCompetitionEditionDto, CreateCompetitionResourceDto, LinkCompetitionSchoolDto, RemoveCompetitionRegistrationDto,
  RegisteredSchoolsQueryDto, UpdateCompetitionEditionDto, UpdateCompetitionResourceDto,
} from './competitions.dto.js';
import { CompetitionRegistrationsService } from './registrations.service.js';
import { CompetitionResourcesService } from './resources.service.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Competitions, public (owner 2026-12-08): the current edition, the bank list, a directory school's facts, the
 * registration check and the registration form. No sign-in; rate-limited per address.
 */
@ApiTags('competitions')
@Controller('competitions')
export class CompetitionsPublicController {
  constructor(private readonly registrations: CompetitionRegistrationsService) {}

  /** The edition the public form is for (null when none is open or closed), with its registration state and notice. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  @Get('editions/current')
  currentEdition() {
    return this.registrations.currentEdition();
  }

  /** The managed bank list (active banks) with each bank's account-number rule. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  @Get('banks')
  banks() {
    return this.registrations.banks();
  }

  /**
   * A directory school's public facts: place, ownership and education levels (the form prefills and warns), plus a
   * masked hint of its primary teacher (initial and last name, masked e-mail and phone; null when there is none) for
   * "Use our records". Never the full name, e-mail or phone.
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  @Get('schools/:id/facts')
  schoolFacts(@Param('id', ParseUUIDPipe) id: string) {
    return this.registrations.schoolFacts(id);
  }

  /**
   * Is a school registered for the (current) edition? Exactly one of schoolId or schoolCode (6 digits). Status and
   * date only: never a reference or personal data. 20 a minute and 200 a day per address.
   */
  @Public()
  @Throttle({ default: { limit: 20, ttl: MINUTE }, ip: { limit: 200, ttl: DAY } })
  @Header('Cache-Control', 'no-store')
  @Get('registrations/check')
  check(@Query() q: CheckRegistrationQueryDto) {
    if (!!q.schoolId === !!q.schoolCode) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_CHECK_QUERY', 'Give either the school (from the list) or its 6-digit code.');
    }
    return this.registrations.check(q);
  }

  /**
   * The registered schools of the (current) edition, like the reference site's public list (owner 2026-12-08): school
   * name, code, place, status and date only. Search by name or code; 30 a minute per address.
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  @Header('Cache-Control', 'no-store')
  @Get('registrations/registered-schools')
  registeredSchools(@Query() q: RegisteredSchoolsQueryDto) {
    return this.registrations.registeredSchools(q);
  }

  /**
   * Register a school (201), or replay the stored answer for a retry with the same Idempotency-Key and body (200,
   * replayed: true). 5 a minute and 30 an hour per address.
   */
  @Public()
  @Throttle({ default: { limit: 5, ttl: MINUTE }, ip: { limit: 30, ttl: HOUR } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'A UUID v4, the same for every retry of one form.' })
  @ApiBody({ type: CompetitionRegistrationBodyDoc })
  @Post('registrations')
  async register(
    @Headers('idempotency-key') key: string | undefined, @Body() body: Record<string, unknown>, @Res({ passthrough: true }) res: Response,
  ) {
    const out = await this.registrations.register(key, body);
    res.status(out.status);
    return out.body;
  }
}

/** Competitions: editions and registrations, for staff (competitions.registrations.view / .manage). */
@ApiTags('competitions')
@Controller('admin/competitions')
export class AdminCompetitionRegistrationsController {
  constructor(private readonly registrations: CompetitionRegistrationsService) {}

  @Get('editions')
  @RequirePermission('competitions.registrations.view')
  editions() {
    return this.registrations.editions();
  }

  @Post('editions')
  @RequirePermission('competitions.registrations.manage')
  createEdition(@Body() body: CreateCompetitionEditionDto, @CurrentUser() user: AuthUser) {
    return this.registrations.createEdition(body, user);
  }

  @Patch('editions/:id')
  @RequirePermission('competitions.registrations.manage')
  updateEdition(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateCompetitionEditionDto, @CurrentUser() user: AuthUser) {
    return this.registrations.updateEdition(id, body, user);
  }

  @Get('registrations')
  @RequirePermission('competitions.registrations.view')
  list(@Query() q: CompetitionRegistrationListDto) {
    return this.registrations.list(q);
  }

  @Get('registrations/stats')
  @RequirePermission('competitions.registrations.view')
  stats(@Query() q: CompetitionStatsQueryDto) {
    return this.registrations.stats(q.editionId);
  }

  /** competition-registrations-<year>.csv / .xlsx (full values). */
  @Get('registrations/export')
  @RequirePermission('competitions.registrations.manage')
  async export(@Query() q: CompetitionRegistrationExportDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { format, ...filters } = q;
    const file = await this.registrations.export(filters, format, user);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }

  /** The full record and its history; contacts and bank accounts masked without competitions.registrations.manage. */
  @Get('registrations/:id')
  @RequirePermission('competitions.registrations.view')
  detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.registrations.detail(id, user);
  }

  @Post('registrations/:id/status')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.registrations.manage')
  changeStatus(@Param('id', ParseUUIDPipe) id: string, @Body() body: ChangeCompetitionRegistrationStatusDto, @CurrentUser() user: AuthUser) {
    return this.registrations.changeStatus(id, body, user);
  }

  /** A correction with a reason: the same rules as the public form (422 field problems); not the edition or the school. */
  @Patch('registrations/:id')
  @RequirePermission('competitions.registrations.manage')
  @ApiBody({ type: CompetitionRegistrationCorrectionDoc })
  correct(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.registrations.correct(id, body, user);
  }

  @Post('registrations/:id/link-school')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.registrations.manage')
  linkSchool(@Param('id', ParseUUIDPipe) id: string, @Body() body: LinkCompetitionSchoolDto, @CurrentUser() user: AuthUser) {
    return this.registrations.linkSchool(id, body.schoolId, user);
  }

  /**
   * Owner 2026-12-09: remove a registration for good (the school asked, or it was made by mistake), so the school can
   * register again. The registration and its history are deleted; the audit log keeps the reference and the reason.
   */
  @Post('registrations/:id/remove')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.registrations.manage')
  remove(@Param('id', ParseUUIDPipe) id: string, @Body() body: RemoveCompetitionRegistrationDto, @CurrentUser() user: AuthUser) {
    return this.registrations.remove(id, body.reason, user);
  }
}

/** Competition resources for every signed-in role (competitions.resources.view): PUBLISHED only, anything else 404. */
@ApiTags('competitions')
@Controller('competitions/resources')
export class CompetitionResourcesController {
  constructor(private readonly resources: CompetitionResourcesService) {}

  @Get()
  @RequirePermission('competitions.resources.view')
  list(@Query() q: CompetitionResourceListDto) {
    return this.resources.viewerList(q);
  }

  /** The years, subjects and types that have published resources (in a category). */
  @Get('filters')
  @RequirePermission('competitions.resources.view')
  filters(@Query() q: CompetitionResourceFiltersDto) {
    return this.resources.filters(q.category);
  }

  @Get(':id/question-paper')
  @RequirePermission('competitions.resources.view')
  questionPaper(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.resources.viewerFile(id, 'QUESTION_PAPER', res);
  }

  @Get(':id/marking-guide')
  @RequirePermission('competitions.resources.view')
  markingGuide(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.resources.viewerFile(id, 'MARKING_GUIDE', res);
  }
}

/**
 * Competition resources for anyone, without signing in (owner 2026-12-08): the same PUBLISHED resources as the
 * signed-in libraries and their current question papers; drafts, archived resources and earlier file versions stay 404.
 * Marking guides need a sign-in (owner: shown, but sign in to download): the list says whether there is one. No staff names.
 * Rate-limited per address.
 */
@ApiTags('competitions')
@Controller('competitions/public/resources')
export class CompetitionPublicResourcesController {
  constructor(private readonly resources: CompetitionResourcesService) {}

  /** Published competition resources, for anyone (no sign-in): no staff names or ids. 60 a minute per address. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  @Header('Cache-Control', 'no-store')
  @Get()
  list(@Query() q: CompetitionResourceListDto) {
    return this.resources.publicList(q);
  }

  /** The years, subjects and types that have published resources (in a category), for anyone. 60 a minute per address. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  @Header('Cache-Control', 'no-store')
  @Get('filters')
  filters(@Query() q: CompetitionResourceFiltersDto) {
    return this.resources.filters(q.category);
  }

  /** A published resource's question paper, for anyone; anything else 404. 30 a minute per address. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  @Get(':id/question-paper')
  questionPaper(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.resources.viewerFile(id, 'QUESTION_PAPER', res);
  }
}

/** Competition resources, managed (competitions.resources.manage): every status, files and their earlier versions. */
@ApiTags('competitions')
@Controller('admin/competitions/resources')
export class AdminCompetitionResourcesController {
  constructor(private readonly resources: CompetitionResourcesService) {}

  @Get()
  @RequirePermission('competitions.resources.manage')
  list(@Query() q: AdminCompetitionResourceListDto) {
    return this.resources.adminList(q);
  }

  /** Multipart: the fields, `questionPaper` (required) and `markingGuide` (optional); PDF, Word, PowerPoint, PNG or JPEG, 25 MB. */
  @Post()
  @RequirePermission('competitions.resources.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'questionPaper', maxCount: 1 }, { name: 'markingGuide', maxCount: 1 }], uploadOptions('COMPETITION_RESOURCE', 2)))
  create(
    @Body() body: CreateCompetitionResourceDto,
    @UploadedFiles() files: { questionPaper?: Express.Multer.File[]; markingGuide?: Express.Multer.File[] } | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    return this.resources.create(body, { questionPaper: files?.questionPaper?.[0], markingGuide: files?.markingGuide?.[0] }, user);
  }

  /** The resource and its stored earlier files (versions). */
  @Get(':id')
  @RequirePermission('competitions.resources.manage')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.resources.get(id);
  }

  @Patch(':id')
  @RequirePermission('competitions.resources.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateCompetitionResourceDto, @CurrentUser() user: AuthUser) {
    return this.resources.update(id, body, user);
  }

  /** Multipart `file`: the new question paper (the old one is kept as a version). */
  @Put(':id/question-paper')
  @RequirePermission('competitions.resources.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('COMPETITION_RESOURCE', 1)))
  replaceQuestionPaper(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.resources.replaceFile(id, 'QUESTION_PAPER', file, user);
  }

  /** Multipart `file`: the marking guide, added or replaced (the old one is kept as a version). */
  @Put(':id/marking-guide')
  @RequirePermission('competitions.resources.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('COMPETITION_RESOURCE', 1)))
  replaceMarkingGuide(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.resources.replaceFile(id, 'MARKING_GUIDE', file, user);
  }

  /** Remove the marking guide (kept as a version). */
  @Delete(':id/marking-guide')
  @RequirePermission('competitions.resources.manage')
  removeMarkingGuide(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.resources.removeMarkingGuide(id, user);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.resources.manage')
  publish(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.resources.transition(id, 'publish', user);
  }

  /** Back to DRAFT. */
  @Post(':id/unpublish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.resources.manage')
  unpublish(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.resources.transition(id, 'unpublish', user);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.resources.manage')
  archive(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.resources.transition(id, 'archive', user);
  }

  /** Back to DRAFT. */
  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('competitions.resources.manage')
  restore(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.resources.transition(id, 'restore', user);
  }

  /** Preview the current question paper, whatever the status. */
  @Get(':id/question-paper')
  @RequirePermission('competitions.resources.manage')
  questionPaper(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.resources.adminFile(id, 'QUESTION_PAPER', res);
  }

  /** Preview the current marking guide, whatever the status. */
  @Get(':id/marking-guide')
  @RequirePermission('competitions.resources.manage')
  markingGuide(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.resources.adminFile(id, 'MARKING_GUIDE', res);
  }

  /** Download a stored earlier file (managers only; viewers never see versions). */
  @Get(':id/versions/:versionId/file')
  @RequirePermission('competitions.resources.manage')
  versionFile(@Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string, @Res() res: Response) {
    return this.resources.versionFile(id, versionId, res);
  }
}
