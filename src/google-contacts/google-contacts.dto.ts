/**
 * Google Contacts sync (owner 2026-12-14): the request queries. In a *.dto.ts file so the API documents describe them.
 */
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf } from 'class-validator';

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
  /** After an apply: DONE, CHANGED (left as it is) or FAILED. */
  @IsOptional() @IsIn(['DONE', 'CHANGED', 'FAILED']) result?: 'DONE' | 'CHANGED' | 'FAILED';
}

/** PR 2: the owner's choice for entries of a dry run: CREATE (a new contact), RENAME (your contact), SKIP, or null (default). */
export class GoogleContactsChoiceDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @IsUUID('4', { each: true }) ids!: string[];
  @ValidateIf((_o, v) => v !== null) @IsIn(['CREATE', 'RENAME', 'SKIP']) choice!: 'CREATE' | 'RENAME' | 'SKIP' | null;
}

export class GoogleContactsChangesQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsIn(['DONE', 'UNDONE', 'KEPT', 'UNDO_FAILED']) status?: 'DONE' | 'UNDONE' | 'KEPT' | 'UNDO_FAILED';
}

export class GoogleContactsSkipsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

/** PR 2: automatic saving on or off. */
export class GoogleContactsSettingsDto {
  @IsBoolean() autoSync!: boolean;
}
