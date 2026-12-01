import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

import { COLUMN_GROUPS } from './sheet-layout.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const ROLES = ['VIEWER', 'COMMENTER', 'EDITOR'] as const;

/** PUT /admin/google-workspace/connection: connect the ROF Shared Drive (the service account must be a member). */
export class ConnectGoogleWorkspaceDto {
  @IsString() @Transform(trim) @Length(5, 200)
  sharedDriveId!: string;

  /** The folder inside the Shared Drive that holds everything the LMS creates (default "ROF LMS"). */
  @IsOptional() @IsString() @Transform(trim) @Length(1, 100)
  rootFolderName?: string;

  /** "/"-separated folders below the root; {year}, {programme}, {round}, {test} are replaced. */
  @IsOptional() @IsString() @Transform(trim) @Length(1, 300)
  folderTemplate?: string;

  @IsOptional() @IsString() @Transform(trim) @Length(1, 100)
  papersFolderName?: string;
}

export class DisconnectQueryDto {
  /** "true": also remove every collaborator's access to the spreadsheets and papers folders. */
  @IsOptional() @IsIn(['true', 'false'])
  revokeAccess?: 'true' | 'false';
}

export class SheetsQueryDto {
  @IsOptional() @IsUUID()
  programmeId?: string;

  @IsOptional() @IsIn(['GENERATING', 'ACTIVE', 'FAILED', 'PAUSED', 'DISCONNECTED'])
  status?: string;
}

export class CandidateTestsQueryDto {
  @IsOptional() @IsUUID()
  programmeId?: string;
}

/** POST /admin/google-workspace/sheets: a spreadsheet for one examination, year and round (generated in the background). */
export class CreateSheetDto {
  @IsUUID()
  testId!: string;

  @Type(() => Number) @IsInt() @Min(2020) @Max(2100)
  year!: number;

  @IsString() @Transform(trim) @Length(1, 60)
  roundLabel!: string;

  @IsOptional() @IsString() @Transform(trim) @Length(1, 150)
  title?: string;
}

/** PUT …/sheets/:id/columns: which column groups accept edits from the spreadsheet. */
export class EditableGroupsDto {
  @IsOptional() @IsBoolean() IDENTITY?: boolean;
  @IsOptional() @IsBoolean() MARKS?: boolean;
  @IsOptional() @IsBoolean() CAMP?: boolean;
  @IsOptional() @IsBoolean() REMARKS?: boolean;
}

export class SheetStatusDto {
  @IsIn(['ACTIVE', 'PAUSED'])
  status!: 'ACTIVE' | 'PAUSED';
}

export class AddCollaboratorDto {
  @IsEmail() @Transform(trim) @Length(3, 254)
  email!: string;

  @IsIn(ROLES)
  role!: (typeof ROLES)[number];

  /** Editors only: the column groups this person may edit. */
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsIn(COLUMN_GROUPS, { each: true })
  groups?: string[];

  /** Send Google's sharing e-mail (default true). */
  @IsOptional() @IsBoolean()
  notify?: boolean;

  @IsOptional() @IsString() @Transform(trim) @Length(0, 500)
  message?: string;
}

export class UpdateCollaboratorDto {
  @IsOptional() @IsIn(ROLES)
  role?: (typeof ROLES)[number];

  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsIn(COLUMN_GROUPS, { each: true })
  groups?: string[];
}

export class PaperCopiesQueryDto {
  @IsOptional() @IsIn(['PENDING', 'COPYING', 'COPIED', 'FAILED', 'SKIPPED', 'SUPERSEDED'])
  status?: string;
}
