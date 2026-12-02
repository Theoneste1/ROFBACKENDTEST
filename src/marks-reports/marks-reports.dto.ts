import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { CAMP_VALUES, CHEATING_VALUES, type CampValue, type CheatingValue } from './submission-flags.service.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** The student information columns a report may show (only fields the LMS already stores; never contact details). */
export const STUDENT_COLUMNS = [
  'fullName', 'firstName', 'lastName', 'gender', 'username', 'paperCode', 'schoolName', 'schoolCode', 'district', 'province', 'sector',
  'schoolLocation', 'programme', 'level', 'grade', 'test', 'submittedAt', 'markingProgress',
] as const;
export type StudentColumn = (typeof STUDENT_COLUMNS)[number];
/** Owner 2026-11-30: the paper code is no longer offered (still accepted, so older saved layouts keep working; never shown). */
export const HIDDEN_COLUMNS: readonly StudentColumn[] = ['paperCode'];
export const OFFERED_COLUMNS = STUDENT_COLUMNS.filter((c) => !HIDDEN_COLUMNS.includes(c));
/** Owner 2026-11-30: "Level" is the class from registration (S1–S6). */
export const DEFAULT_COLUMNS: StudentColumn[] = ['fullName', 'schoolName', 'grade'];
export const GRADES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;
export const CONDITION_OPS = ['is', 'contains', 'atLeast', 'atMost'] as const;
export const SUBMISSION_STATUSES = ['SUBMITTED', 'ASSIGNED', 'MARKING_IN_PROGRESS', 'MARKED', 'APPROVED', 'PUBLISHED', 'RETURNED', 'AWAITING_SECOND_MARKING'] as const;
export const PROGRESS_VALUES = ['COMPLETE', 'IN_PROGRESS', 'NOT_STARTED'] as const;

export class MarksReportOptionsQueryDto {
  /** The programme (subject) whose tests, schools and templates are listed; omitted: only the programmes. */
  @IsOptional() @IsUUID()
  programmeId?: string;
}

/**
 * A filter on anything in the report (owner 2026-11-30: "filter based on something he wants from the data"): a student
 * column (its key), "total", a question ("q1", "q2" …), "suspectedCheating" or "comingToCamp"; "is" / "contains" compare
 * the shown text (any case), "atLeast" / "atMost" a number (a question or total without a mark never matches those).
 */
export class MarksReportConditionDto {
  @IsString() @Length(1, 40)
  field!: string;

  @IsIn(CONDITION_OPS)
  op!: (typeof CONDITION_OPS)[number];

  @IsString() @Transform(trim) @Length(1, 100)
  value!: string;
}

export class MarksReportFiltersDto {
  /** The Olympiad level of the paper (Junior, Senior …). */
  @IsOptional() @IsString() @Length(1, 30)
  level?: string;

  /** The class from registration (S1–S6). */
  @IsOptional() @IsIn(GRADES)
  grade?: (typeof GRADES)[number];

  /** Any further conditions; a row must meet every one. */
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => MarksReportConditionDto)
  conditions?: MarksReportConditionDto[];

  @IsOptional() @IsUUID()
  schoolId?: string;

  @IsOptional() @IsString() @Transform(trim) @Length(1, 100)
  district?: string;

  /** One student (their user id). */
  @IsOptional() @IsUUID()
  studentId?: string;

  @IsOptional() @IsIn(SUBMISSION_STATUSES)
  submissionStatus?: (typeof SUBMISSION_STATUSES)[number];

  /** COMPLETE: every question approved; IN_PROGRESS: some marking done; NOT_STARTED: none yet. */
  @IsOptional() @IsIn(PROGRESS_VALUES)
  markingProgress?: (typeof PROGRESS_VALUES)[number];
  /** Suspected to Cheat: Not assessed / Yes / No (owner 2026-11-30). */
  @IsOptional() @IsIn(CHEATING_VALUES)
  suspectedCheating?: CheatingValue;

  /** Coming to Camp: Not decided / Yes / No (owner 2026-11-30). */
  @IsOptional() @IsIn(CAMP_VALUES)
  comingToCamp?: CampValue;
}

export class MarksReportOptionsDto {
  /** Show each question's marking state (on screen and as extra columns in the documents). */
  @IsOptional() @IsBoolean()
  showStatus?: boolean;

  /** Include the marking details (first / second proposals, Head Coach decision, final). */
  @IsOptional() @IsBoolean()
  showDetails?: boolean;
  /** The "Suspected to Cheat" column, after the total (default shown). */
  @IsOptional() @IsBoolean()
  showCheating?: boolean;

  /** The suspected-cheating note next to it (default hidden: it is sensitive). */
  @IsOptional() @IsBoolean()
  showCheatingNote?: boolean;

  /** The "Coming to Camp" column (default shown). */
  @IsOptional() @IsBoolean()
  showCamp?: boolean;

  /** The "Submitted Paper" column, last, with the Open paper link (default shown). */
  @IsOptional() @IsBoolean()
  showPaper?: boolean;
}

/** POST /admin/marks-reports/report and …/export. */
export class MarksReportRequestDto {
  @IsUUID()
  programmeId!: string;

  /** One test, or several compatible tests (same questions and maxima) of the programme. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsUUID('all', { each: true })
  testIds!: string[];

  @IsOptional() @ValidateNested() @Type(() => MarksReportFiltersDto)
  filters?: MarksReportFiltersDto;

  /** Student information columns, in order. */
  @IsOptional() @IsArray() @ArrayMaxSize(STUDENT_COLUMNS.length) @IsIn(STUDENT_COLUMNS, { each: true })
  columns?: StudentColumn[];

  @IsOptional() @ValidateNested() @Type(() => MarksReportOptionsDto)
  options?: MarksReportOptionsDto;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit?: number;
}

export class MarksReportExportDto extends MarksReportRequestDto {
  @IsIn(['xlsx', 'pdf'])
  format!: 'xlsx' | 'pdf';

  /** One student's own report (their paper in the chosen test). */
  @IsOptional() @IsUUID()
  submissionId?: string;
}

export class MarksReportTemplatesQueryDto {
  @IsUUID()
  programmeId!: string;
}

/** A saved report layout of one programme: the student columns in order and the presentation options. */
export class MarksReportTemplateDto {
  @IsString() @Transform(trim) @Length(3, 120)
  name!: string;

  @IsOptional() @IsString() @Transform(trim) @Length(0, 500)
  description?: string;

  @IsUUID()
  programmeId!: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(STUDENT_COLUMNS.length) @IsIn(STUDENT_COLUMNS, { each: true })
  columns!: StudentColumn[];

  @IsOptional() @ValidateNested() @Type(() => MarksReportOptionsDto)
  options?: MarksReportOptionsDto;
}


/** PUT /admin/marks-reports/access: switch a Coach's marks report access for one subject on or off. */
export class MarksReportAccessDto {
  @IsUUID()
  programmeId!: string;

  @IsUUID()
  coachId!: string;

  @IsBoolean()
  granted!: boolean;
}

export class MarkChangesQueryDto {
  @IsOptional() @IsUUID()
  programmeId?: string;

  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN'])
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

  @IsOptional() @IsUUID()
  submissionId?: string;
}

/** POST /admin/marks-reports/mark-changes/:id/approve (Google Workspace stage 4): an optional note. */
export class ApproveMarkChangeDto {
  @IsOptional() @IsString() @Transform(trim) @Length(0, 500)
  note?: string;
}

/** POST /admin/marks-reports/mark-changes/:id/reject: the reason is required. */
export class RejectMarkChangeDto {
  @IsString() @Transform(trim) @Length(3, 500)
  note!: string;
}

/** POST /marking/marks-reports/mark-changes: a Coach with access changes one approved question mark (applied at once). */
export class ProposeMarkChangeDto {
  @IsUUID()
  submissionId!: string;

  @Type(() => Number) @IsInt() @Min(1) @Max(200)
  questionOrder!: number;

  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  newMarks!: number;

  @IsString() @Transform(trim) @Length(3, 500)
  reason!: string;
}

/** PUT …/flags: record or change Suspected to Cheat (with its note when Yes) and/or Coming to Camp. */
export class SubmissionFlagsDto {
  @IsOptional() @IsIn(CHEATING_VALUES)
  suspectedCheating?: CheatingValue;

  /** A short explanation when Suspected to Cheat is Yes (empty or null removes it). */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Transform(trim) @Length(0, 500)
  cheatingNote?: string | null;

  @IsOptional() @IsIn(CAMP_VALUES)
  comingToCamp?: CampValue;
}
