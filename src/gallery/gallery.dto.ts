import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** A new Gallery photo (multipart: the file, then these fields as text). */
export class CreateGalleryPhotoDto {
  @IsString() @Transform(trim) @Length(2, 120, { message: 'Give the photo a title (2 to 120 characters).' })
  title!: string;

  @Type(() => Number) @IsInt() @Min(2000, { message: 'The year must be 2000 or later.' }) @Max(2100)
  year!: number;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(120)
  place?: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(500)
  caption?: string;

  /** Lower first within its year (default 0). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000)
  sortOrder?: number;
}

/** Changing a photo's words, year or order (the image itself is replaced by removing it and adding a new one). */
export class UpdateGalleryPhotoDto {
  @IsOptional() @IsString() @Transform(trim) @Length(2, 120, { message: 'Give the photo a title (2 to 120 characters).' })
  title?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100)
  year?: number;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(120)
  place?: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(500)
  caption?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000)
  sortOrder?: number;
}
