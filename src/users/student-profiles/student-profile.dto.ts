import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
export const VISIBILITIES = ['STUDENTS', 'STAFF', 'HIDDEN'] as const;
type Vis = (typeof VISIBILITIES)[number];

/** PUT /me/profile (students): only the parts a student may manage; official records are never here. */
export class UpdateMyProfileDto {
  /** A short introduction (at most 500 characters); empty clears it. */
  @IsOptional() @IsString() @Transform(trim) @MaxLength(500)
  bio?: string;

  @IsOptional() @IsIn(VISIBILITIES) showName?: Vis;
  @IsOptional() @IsIn(VISIBILITIES) showPicture?: Vis;
  @IsOptional() @IsIn(VISIBILITIES) showSchool?: Vis;
  @IsOptional() @IsIn(VISIBILITIES) showBio?: Vis;
  @IsOptional() @IsIn(VISIBILITIES) showAchievements?: Vis;
  @IsOptional() @IsIn(VISIBILITIES) showHistory?: Vis;

  /** Found through the student search. */
  @IsOptional() @IsBoolean() discoverable?: boolean;
}

/** GET /students/search (students): discoverable profiles only. */
export class SearchStudentsQueryDto {
  /** Part of a username, of a visible name, or of a visible school name (2–60 characters). */
  @IsString() @Transform(trim) @Length(2, 60)
  q!: string;

  @IsOptional() @IsIn(['MATHEMATICS', 'PHYSICS', 'COMPUTING'])
  programme?: 'MATHEMATICS' | 'PHYSICS' | 'COMPUTING';
}

export const CORRECTION_FIELDS = ['SCHOOL', 'PROGRAMME', 'LEVEL', 'ACHIEVEMENT', 'HISTORY', 'NAME', 'OTHER'] as const;

/** POST /me/profile/corrections (students): ask ROF to correct official information. */
export class CreateCorrectionDto {
  @IsIn(CORRECTION_FIELDS)
  field!: (typeof CORRECTION_FIELDS)[number];

  /** What is wrong and what it should be (5–1000 characters). */
  @IsString() @Transform(trim) @Length(5, 1000)
  message!: string;
}

export const ACHIEVEMENT_KINDS = ['AWARD', 'QUALIFICATION', 'TEAM_SELECTION', 'PARTICIPATION', 'OTHER'] as const;

/** POST /admin/students/:id/achievements (staff): an official achievement or milestone (a draft until published). */
export class CreateAchievementDto {
  @IsIn(ACHIEVEMENT_KINDS)
  kind!: (typeof ACHIEVEMENT_KINDS)[number];

  @IsString() @Transform(trim) @Length(3, 150)
  title!: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(1000)
  description?: string;

  /** The programme (subject); omitted for an achievement that is not tied to one. */
  @IsOptional() @IsUUID()
  disciplineId?: string;

  @Type(() => Number) @IsInt() @Min(2000) @Max(2100)
  year!: number;

  /** true: published at once (otherwise a draft only staff see). */
  @IsOptional() @IsBoolean()
  publish?: boolean;
}

/** PUT /admin/achievements/:id (staff): correct an achievement (published ones stay published). */
export class UpdateAchievementDto {
  @IsOptional() @IsIn(ACHIEVEMENT_KINDS) kind?: (typeof ACHIEVEMENT_KINDS)[number];
  @IsOptional() @IsString() @Transform(trim) @Length(3, 150) title?: string;
  @IsOptional() @IsString() @Transform(trim) @MaxLength(1000) description?: string;
  @IsOptional() @IsUUID() disciplineId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number;
}

/** POST /admin/achievements/:id/withdraw (staff). */
export class WithdrawAchievementDto {
  @IsString() @Transform(trim) @Length(3, 500)
  reason!: string;
}

/** POST /admin/profile-corrections/:id/review (staff). */
export class ReviewCorrectionDto {
  @IsIn(['RESOLVED', 'REJECTED'])
  status!: 'RESOLVED' | 'REJECTED';

  @IsString() @Transform(trim) @Length(3, 1000)
  response!: string;
}

/** GET /admin/profile-corrections (staff). */
export class ListCorrectionsQueryDto {
  @IsOptional() @IsIn(['OPEN', 'RESOLVED', 'REJECTED'])
  status?: 'OPEN' | 'RESOLVED' | 'REJECTED';
}

/** POST /admin/students/:id/profile/moderate (staff): safeguarding and inappropriate content. */
export class ModerateProfileDto {
  /** Remove the biography. (A picture is removed with DELETE /users/:id/avatar.) */
  @IsOptional() @IsBoolean() clearBio?: boolean;

  /** true: lock the profile to staff (out of the search, nothing optional shown to students); false: unlock. */
  @IsOptional() @IsBoolean() lock?: boolean;

  @IsString() @Transform(trim) @Length(3, 500)
  reason!: string;
}
