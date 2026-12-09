import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

export class CreatePredefinedEmailDto {
  @IsString() @MaxLength(120) name: string;
  @IsString() @MaxLength(200) subject: string;
  @IsString() @MaxLength(50_000) body: string;
}

export class UpdatePredefinedEmailDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @IsString() @MaxLength(50_000) body?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class PreviewPredefinedEmailDto {
  @IsString() @MaxLength(200) subject: string;
  @IsString() @MaxLength(50_000) body: string;
}

export class GrantPredefinedEmailSenderDto {
  @IsUUID() userId: string;
  @IsString() @MinLength(3) @MaxLength(500) reason: string;
  @IsOptional() @IsISO8601() expiresAt?: string;
}

export class PredefinedEmailRecipientDto {
  /** Checked by the service (422 with the position of each malformed address). */
  @IsString() @MaxLength(320) email: string;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsUUID() schoolId?: string;
}

export class SendPredefinedEmailDto {
  @IsUUID() idempotencyKey: string;
  @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => PredefinedEmailRecipientDto) recipients: PredefinedEmailRecipientDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID('all', { each: true }) extraAttachmentIds?: string[];
}

export class PredefinedEmailSearchDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class PredefinedEmailSchoolsDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsString() @MaxLength(100) district?: string;
  @IsOptional() @IsIn(['true', 'false']) registered?: 'true' | 'false';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}

export class PredefinedEmailPageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}
