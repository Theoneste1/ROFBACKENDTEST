/**
 * Competitions (owner 2026-12-08): request shapes. The public registration body and an Administrator's correction are
 * checked by registration.rules.ts (field problems keyed by path, 422); their classes here document them (OpenAPI).
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf,
} from 'class-validator';

import { PaginationQueryDto } from '../common/pagination.js';

export const EDITION_STATUSES = ['DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED'] as const;
export const CATEGORIES = ['PRIMARY', 'JUNIOR', 'SENIOR'] as const;
export const SUBJECTS = ['MATHEMATICS', 'PHYSICS', 'COMPUTING'] as const;
export const RESOURCE_TYPES = ['MODEL_QUESTIONS', 'PAST_PAPER', 'OTHER'] as const;
/** Owner 2026-12-09: the language of a competition resource. */
export const RESOURCE_LANGUAGES = ['ENGLISH', 'KINYARWANDA'] as const;
export const RESOURCE_STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const;
const STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
const SCHOOL_TYPES = ['PUBLIC', 'GOVERNMENT_AIDED', 'PRIVATE'] as const;
const CONTACT_ROLES = ['TEACHER', 'HEAD_TEACHER', 'DEPUTY_HEAD_TEACHER', 'DIRECTOR_OF_STUDIES', 'OTHER'] as const;

/** The URL slugs (primary, juniors, seniors) are accepted as well as the values. */
const SLUGS: Record<string, string> = { primary: 'PRIMARY', juniors: 'JUNIOR', junior: 'JUNIOR', seniors: 'SENIOR', senior: 'SENIOR' };
const category = ({ value }: { value: unknown }) => (typeof value === 'string' ? SLUGS[value.toLowerCase()] ?? value.toUpperCase() : value);
const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

// ── Public ────────────────────────────────────────────────────────────────────

/** Exactly one of schoolId or schoolCode (checked by the controller: 400 otherwise). */
export class CheckRegistrationQueryDto {
  @IsOptional() @IsUUID() schoolId?: string;
  /** Exactly 6 digits (no partial match). */
  @IsOptional() @IsString() @Matches(/^\d{6}$/) schoolCode?: string;
  @IsOptional() @IsUUID() editionId?: string;
}

/** The public list of registered schools (owner 2026-12-08): school facts only, never people, numbers or bank data. */
export class RegisteredSchoolsQueryDto extends PaginationQueryDto {
  /** School name (contains, any case) or code (starts with); 2–80 characters. */
  @IsOptional() @Transform(emptyToUndefined) @IsString() @Length(2, 80) q?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @Length(2, 60) district?: string;
  @IsOptional() @IsUUID() editionId?: string;
}

export class RegistrationPersonDoc {
  firstName: string;
  lastName: string;
  email: string;
  /** 07XXXXXXXX, 2507…, +2507… or +<country><number>; stored as E.164. */
  phone: string;
}
export class RegistrationContactDoc extends RegistrationPersonDoc {
  @ApiProperty({ enum: CONTACT_ROLES }) role: string;
  /** Required when role is OTHER (2–60 characters). */
  roleOther?: string;
}
export class RegistrationCoordinatorDoc extends RegistrationPersonDoc {
  testDeliveryEmail: string;
}
/**
 * The public form's coordinator: the typed details above, OR "Use our records" (owner 2026-12-08):
 * `{ useSchoolRecord: true, phone?, testDeliveryEmail? }` — the chosen directory school's primary teacher; the server
 * fills the name, e-mail and phone from the account (422 coordinator.useSchoolRecord when there is none; 422
 * coordinator.phone when the account has no phone and none is given). Tests go to the teacher's e-mail unless another
 * is given.
 */
export class RegistrationPublicCoordinatorDoc extends RegistrationCoordinatorDoc {
  useSchoolRecord?: boolean;
}
export class RegistrationNotListedDoc {
  name: string;
  /** Exactly 6 digits; refused (422 SCHOOL_IN_DIRECTORY) when a directory school has it. */
  code: string;
  province: string;
  district: string;
  sector: string;
  cell?: string;
}
export class RegistrationSchoolDoc {
  /** A directory school (exactly one of schoolId and notListed). */
  schoolId?: string;
  notListed?: RegistrationNotListedDoc;
}
export class RegistrationBankDoc {
  /** An active bank of the managed list (GET /competitions/banks). */
  bankName: string;
  /** Spaces and hyphens are removed, then the bank's digits rule applies. */
  accountNumber: string;
}
export class RegistrationCountsDoc {
  primaryP5P6: number;
  juniorS1S3: number;
  seniorS4S5: number;
}
/** POST /competitions/registrations (header Idempotency-Key: a UUID v4). Unknown fields are refused. */
export class CompetitionRegistrationBodyDoc {
  editionId: string;
  contact: RegistrationContactDoc;
  school: RegistrationSchoolDoc;
  @ApiProperty({ enum: SCHOOL_TYPES }) schoolType: string;
  headTeacher: RegistrationPersonDoc;
  coordinator: RegistrationPublicCoordinatorDoc;
  schoolBank?: RegistrationBankDoc;
  coordinatorBank?: RegistrationBankDoc;
  studentCounts: RegistrationCountsDoc;
  comments?: string;
  additionalInfo?: string;
}

/** PATCH /admin/competitions/registrations/:id: a reason and any sections to correct (not the edition or the school). */
export class CompetitionRegistrationCorrectionDoc {
  /** 3–500 characters. */
  reason: string;
  contact?: RegistrationContactDoc;
  @ApiPropertyOptional({ enum: SCHOOL_TYPES }) schoolType?: string;
  headTeacher?: RegistrationPersonDoc;
  coordinator?: RegistrationCoordinatorDoc;
  /** null removes the bank details. */
  schoolBank?: RegistrationBankDoc | null;
  coordinatorBank?: RegistrationBankDoc | null;
  studentCounts?: RegistrationCountsDoc;
  comments?: string | null;
  additionalInfo?: string | null;
}

// ── Editions ──────────────────────────────────────────────────────────────────

export class CreateCompetitionEditionDto {
  @Type(() => Number) @IsInt() @Min(2020) @Max(2100) year: number;
  @IsString() @Length(3, 120) name: string;
  @IsIn(EDITION_STATUSES) status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
  @IsDateString() registrationOpensAt: string;
  @IsDateString() registrationClosesAt: string;
  @IsOptional() @IsString() @MaxLength(500) closedMessage?: string | null;
  /** Owner 2026-12-08: the competition day (the confirmation e-mail gives it; tests are e-mailed 2 days before). */
  @IsOptional() @IsDateString() competitionDate?: string | null;
  /** Owner 2026-12-08: information for registered schools, in the confirmation e-mail. */
  @IsOptional() @IsString() @MaxLength(4000) schoolInformation?: string | null;
}

export class UpdateCompetitionEditionDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(2020) @Max(2100) year?: number;
  @IsOptional() @IsString() @Length(3, 120) name?: string;
  @IsOptional() @IsIn(EDITION_STATUSES) status?: 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
  @IsOptional() @IsDateString() registrationOpensAt?: string;
  @IsOptional() @IsDateString() registrationClosesAt?: string;
  @IsOptional() @ValidateIf((o: UpdateCompetitionEditionDto) => o.closedMessage !== null) @IsString() @MaxLength(500) closedMessage?: string | null;
  /** The competition day; null clears it. */
  @IsOptional() @ValidateIf((o: UpdateCompetitionEditionDto) => o.competitionDate !== null) @IsDateString() competitionDate?: string | null;
  /** Information for registered schools; null clears it. */
  @IsOptional() @ValidateIf((o: UpdateCompetitionEditionDto) => o.schoolInformation !== null) @IsString() @MaxLength(4000) schoolInformation?: string | null;
}

// ── Registrations (administrators) ────────────────────────────────────────────

export class CompetitionRegistrationFiltersDto {
  @IsOptional() @IsUUID() editionId?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(100) province?: string;
  @IsOptional() @IsString() @MaxLength(100) district?: string;
  @IsOptional() @IsIn(SCHOOL_TYPES) schoolType?: string;
  @IsOptional() @IsIn(['SCHOOL_NOT_LISTED', 'LEVEL_MISMATCH']) flag?: 'SCHOOL_NOT_LISTED' | 'LEVEL_MISMATCH';
}

export class CompetitionRegistrationListDto extends PaginationQueryDto {
  @IsOptional() @IsUUID() editionId?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(100) province?: string;
  @IsOptional() @IsString() @MaxLength(100) district?: string;
  @IsOptional() @IsIn(SCHOOL_TYPES) schoolType?: string;
  @IsOptional() @IsIn(['SCHOOL_NOT_LISTED', 'LEVEL_MISMATCH']) flag?: 'SCHOOL_NOT_LISTED' | 'LEVEL_MISMATCH';
  @IsOptional() @IsIn(['submittedAt', 'schoolName', 'reference', 'total']) sort?: 'submittedAt' | 'schoolName' | 'reference' | 'total';
  @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
}

export class CompetitionRegistrationExportDto extends CompetitionRegistrationFiltersDto {
  @IsIn(['csv', 'xlsx']) format: 'csv' | 'xlsx';
}

export class CompetitionStatsQueryDto {
  @IsOptional() @IsUUID() editionId?: string;
}

export class ChangeCompetitionRegistrationStatusDto {
  @IsIn(STATUSES) toStatus: (typeof STATUSES)[number];
  /** Required (3–500) except to UNDER_REVIEW or APPROVED. */
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class LinkCompetitionSchoolDto {
  @IsUUID() schoolId: string;
}

/** Owner 2026-12-09: removing a registration for good needs a reason (3–500), kept in the audit log. */
export class RemoveCompetitionRegistrationDto {
  @IsString() @MaxLength(500) reason: string;
}

// ── Resources ─────────────────────────────────────────────────────────────────

export class CompetitionResourceListDto extends PaginationQueryDto {
  @IsOptional() @Transform(category) @IsIn(CATEGORIES) category?: (typeof CATEGORIES)[number];
  @IsOptional() @IsIn(SUBJECTS) subject?: (typeof SUBJECTS)[number];
  @IsOptional() @IsIn(RESOURCE_TYPES) type?: (typeof RESOURCE_TYPES)[number];
  /** Owner 2026-12-09: English or Kinyarwanda; absent = every language. */
  @IsOptional() @IsIn(RESOURCE_LANGUAGES) language?: (typeof RESOURCE_LANGUAGES)[number];
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) academicYear?: number;
  @IsOptional() @IsUUID() editionId?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class AdminCompetitionResourceListDto extends CompetitionResourceListDto {
  @IsOptional() @IsIn(RESOURCE_STATUSES) status?: (typeof RESOURCE_STATUSES)[number];
}

export class CompetitionResourceFiltersDto {
  @IsOptional() @Transform(category) @IsIn(CATEGORIES) category?: (typeof CATEGORIES)[number];
}

/** POST /admin/competitions/resources (multipart: these fields, questionPaper file required, markingGuide file optional). */
export class CreateCompetitionResourceDto {
  @IsString() @Length(3, 150) title: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @Transform(category) @IsIn(CATEGORIES) category: (typeof CATEGORIES)[number];
  @IsIn(SUBJECTS) subject: (typeof SUBJECTS)[number];
  @IsIn(RESOURCE_TYPES) type: (typeof RESOURCE_TYPES)[number];
  /** Owner 2026-12-09: the resource's language (default English). */
  @IsOptional() @IsIn(RESOURCE_LANGUAGES) language?: (typeof RESOURCE_LANGUAGES)[number];
  @Type(() => Number) @IsInt() @Min(2000) @Max(2100) academicYear: number;
  /** Optional: the edition (academicYear must then be its year). */
  @IsOptional() @Transform(emptyToUndefined) @IsUUID() editionId?: string;
  @IsOptional() @IsIn(['DRAFT', 'PUBLISHED']) status?: 'DRAFT' | 'PUBLISHED';
}

/** PATCH /admin/competitions/resources/:id: metadata only (editionId null removes the edition). */
export class UpdateCompetitionResourceDto {
  @IsOptional() @IsString() @Length(3, 150) title?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @Transform(category) @IsIn(CATEGORIES) category?: (typeof CATEGORIES)[number];
  @IsOptional() @IsIn(SUBJECTS) subject?: (typeof SUBJECTS)[number];
  @IsOptional() @IsIn(RESOURCE_TYPES) type?: (typeof RESOURCE_TYPES)[number];
  @IsOptional() @IsIn(RESOURCE_LANGUAGES) language?: (typeof RESOURCE_LANGUAGES)[number];
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) academicYear?: number;
  @IsOptional() @ValidateIf((o: UpdateCompetitionResourceDto) => o.editionId !== null) @IsUUID() editionId?: string | null;
}
