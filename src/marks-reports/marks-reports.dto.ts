import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** The student information columns a report may show (only fields the LMS already stores; never contact details). */
export const STUDENT_COLUMNS = [
  'fullName', 'firstName', 'lastName', 'username', 'paperCode', 'schoolName', 'schoolCode', 'district', 'province', 'sector',
  'schoolLocation', 'programme', 'level', 'grade', 'test', 'submittedAt', 'markingProgress',
] as const;
export type StudentColumn = (typeof STUDENT_COLUMNS)[number];
export const DEFAULT_COLUMNS: StudentColumn[] = ['fullName', 'schoolName', 'level'];
export const SUBMISSION_STATUSES = ['SUBMITTED', 'ASSIGNED', 'MARKING_IN_PROGRESS', 'MARKED', 'APPROVED', 'PUBLISHED', 'RETURNED', 'AWAITING_SECOND_MARKING'] as const;
export const PROGRESS_VALUES = ['COMPLETE', 'IN_PROGRESS', 'NOT_STARTED'] as const;

export class MarksReportOptionsQueryDto {
  /** The programme (subject) whose tests, schools and templates are listed; omitted: only the programmes. */
  @IsOptional() @IsUUID()
  programmeId?: string;
}

export class MarksReportFiltersDto {
  @IsOptional() @IsString() @Length(1, 30)
  level?: string;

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
}

export class MarksReportOptionsDto {
  /** Show each question's marking state (on screen and as extra columns in the documents). */
  @IsOptional() @IsBoolean()
  showStatus?: boolean;

  /** Include the marking details (first / second proposals, Head Coach decision, final). */
  @IsOptional() @IsBoolean()
  showDetails?: boolean;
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

