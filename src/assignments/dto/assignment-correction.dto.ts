import { IsBoolean, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';

/**
 * POST /assignments/:id/corrections[/preview] (Administrators and Super Administrators, owner 2026-11-29): any setting of
 * the assignment at any stage. Every field optional; only what differs is a change.
 */
export class AssignmentCorrectionChangesDto {
  @IsOptional() @IsString() @MaxLength(200)
  title?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  description?: string;

  @IsOptional() @IsString() @MaxLength(20000)
  instructions?: string;

  @IsOptional() @IsISO8601({ strict: true })
  deadline?: string;

  @IsOptional() @IsInt() @Min(0) @Max(100000)
  points?: number;

  @IsOptional() @IsInt() @Min(1) @Max(1000)
  maximumMarks?: number;

  @IsOptional() @IsBoolean()
  allowResubmission?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(20)
  maxResubmissions?: number;

  @IsOptional() @IsBoolean()
  allowLateSubmission?: boolean;

  @IsOptional() @IsUUID()
  courseId?: string;

  @IsOptional() @IsUUID()
  divisionId?: string;
}

export class AssignmentCorrectionDto extends AssignmentCorrectionChangesDto {
  /** Why (3–500 characters; kept in the audit log). Required once students have submitted. */
  @IsOptional() @IsString() @Length(3, 500)
  reason?: string;

  /** true once the Administrator has seen the preview (required once students have submitted). */
  @IsOptional() @IsBoolean()
  confirm?: boolean;
}
