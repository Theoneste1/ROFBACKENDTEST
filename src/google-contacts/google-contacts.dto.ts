/**
 * Google Contacts sync (owner 2026-12-14): the request queries. In a *.dto.ts file so the API documents describe them.
 */
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class GoogleContactsRunsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}

export class GoogleContactsProposalsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  /** CREATE, RENAME, NONE (already correct), REVIEW or SKIP. */
  @IsOptional() @IsIn(['CREATE', 'RENAME', 'NONE', 'REVIEW', 'SKIP']) action?: 'CREATE' | 'RENAME' | 'NONE' | 'REVIEW' | 'SKIP';
  /** A name, a school or a number. */
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}
