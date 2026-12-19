/**
 * Communication Groups (owner 2026-12-13): the request bodies and queries. In a *.dto.ts file so the API documents
 * describe them (the OpenAPI plugin reads DTO files only); each class has a name of its own (a shared name made the
 * documents show another module's body).
 */
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

import type { Role } from '../generated/prisma/client.js';
import {
  EMAIL_BODY_MAX, EMAIL_BODY_MIN, EMAIL_SUBJECT_MAX, EMAIL_SUBJECT_MIN, GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, MAX_ADD_AT_ONCE,
  MAX_EMAIL_ATTACHMENTS, MAX_MESSAGE_ATTACHMENTS, MESSAGE_MAX, POLL_OPTION_MAX, POLL_OPTIONS_MAX, POLL_QUESTION_MAX, REPORT_REASON_MAX,
} from './communication-groups.rules.js';

export const GROUP_ROLES = ['MEMBER', 'MODERATOR', 'ADMIN'] as const;
const toBool = ({ value }: { value: unknown }) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : value);
/** Every LMS role: a group decides who is in it (the service checks membership on every request). */
export const EVERY_ROLE: Role[] = ['STUDENT', 'TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN'];

export class CreateGroupDto {
  @IsString() @Length(2, GROUP_NAME_MAX) name: string;
  @IsOptional() @IsString() @MaxLength(GROUP_DESCRIPTION_MAX) description?: string | null;
  @IsOptional() @IsIn(['ALL_MEMBERS', 'ADMINS_ONLY']) postingPolicy?: 'ALL_MEMBERS' | 'ADMINS_ONLY';
  /** Whether the group's administrators may e-mail the group (default true). */
  @IsOptional() @IsBoolean() adminsCanEmail?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_ADD_AT_ONCE) @IsUUID('all', { each: true }) memberIds?: string[];
  /** Members who become the group's administrators. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) adminIds?: string[];
  /** The creator joins as an administrator (default true); false needs at least one other administrator. */
  @IsOptional() @IsBoolean() joinAsAdmin?: boolean;
}

export class UpdateGroupDto {
  @IsOptional() @IsString() @Length(2, GROUP_NAME_MAX) name?: string;
  @IsOptional() @IsString() @MaxLength(GROUP_DESCRIPTION_MAX) description?: string | null;
  @IsOptional() @IsIn(['ALL_MEMBERS', 'ADMINS_ONLY']) postingPolicy?: 'ALL_MEMBERS' | 'ADMINS_ONLY';
  @IsOptional() @IsBoolean() adminsCanEmail?: boolean;
  /** The version read (a concurrent change is refused instead of overwritten). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedVersion?: number;
}

export class PageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class ListGroupsQueryDto extends PageDto {
  @IsOptional() @IsIn(['mine', 'managed', 'all']) scope?: 'mine' | 'managed' | 'all';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() archived?: boolean;
}

export class MembersQueryDto extends PageDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(GROUP_ROLES) role?: 'MEMBER' | 'MODERATOR' | 'ADMIN';
}

export class CandidatesQueryDto extends PageDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(EVERY_ROLE) role?: string;
  @IsOptional() @IsUUID() schoolId?: string;
}

export class AddMembersDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_ADD_AT_ONCE) @IsUUID('all', { each: true }) userIds: string[];
  @IsOptional() @IsIn(GROUP_ROLES) role?: 'MEMBER' | 'MODERATOR' | 'ADMIN';
}

export class ImportMembersDto {
  @IsIn(['CAMP', 'COMPETITION']) source: 'CAMP' | 'COMPETITION';
  @IsOptional() @IsUUID() campId?: string;
  /** A camp's invitations by answer (none: every invitation of the camp). */
  @IsOptional() @IsIn(['ATTENDING', 'PENDING', 'DECLINED']) response?: 'ATTENDING' | 'PENDING' | 'DECLINED';
  @IsOptional() @IsUUID() editionId?: string;
}

export class MemberRoleDto {
  @IsIn(GROUP_ROLES) role: 'MEMBER' | 'MODERATOR' | 'ADMIN';
}

export class MessagesQueryDto extends PageDto {
  @IsOptional() @IsIn(['all', 'announcements', 'pinned', 'questions']) view?: 'all' | 'announcements' | 'pinned' | 'questions';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

/** A choice question in a topic (owner 2026-12-19): 2 to 10 options; one answer unless allowMultiple; an optional closing time. */
export class GroupPollDto {
  @IsString() @Length(1, POLL_QUESTION_MAX + 50) question: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(POLL_OPTIONS_MAX) @IsString({ each: true }) @MaxLength(POLL_OPTION_MAX + 50, { each: true }) options: string[];
  @IsOptional() @IsBoolean() allowMultiple?: boolean;
  /** ISO date and time; null or absent: open until closed by hand. */
  @IsOptional() @IsDateString() closesAt?: string | null;
}

export class PostMessageDto {
  @IsString() @Length(1, MESSAGE_MAX + 100) body: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsBoolean() isAnnouncement?: boolean;
  /** A topic marked as a question (the "Questions" filter). */
  @IsOptional() @IsBoolean() isQuestion?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_MESSAGE_ATTACHMENTS) @IsUUID('all', { each: true }) attachmentIds?: string[];
  /** A choice question (the group's moderators and administrators only). */
  @IsOptional() @ValidateNested() @Type(() => GroupPollDto) poll?: GroupPollDto;
}

/** Change a choice question: the wording and options only while nobody has answered. */
export class EditGroupPollDto {
  @IsOptional() @IsString() @Length(1, POLL_QUESTION_MAX + 50) question?: string;
  @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(POLL_OPTIONS_MAX) @IsString({ each: true }) @MaxLength(POLL_OPTION_MAX + 50, { each: true }) options?: string[];
  @IsOptional() @IsBoolean() allowMultiple?: boolean;
  /** ISO date and time, or null to remove the closing time. */
  @IsOptional() @IsDateString() closesAt?: string | null;
}

/** One's answer: the chosen options (one unless the question allows several). */
export class GroupPollVoteDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(POLL_OPTIONS_MAX) @IsUUID('all', { each: true }) optionIds: string[];
}

export class EditMessageDto {
  @IsString() @Length(1, MESSAGE_MAX + 100) body: string;
}

export class ReportMessageDto {
  @IsString() @Length(3, REPORT_REASON_MAX) reason: string;
}

export class ReportsQueryDto extends PageDto {
  @IsOptional() @IsIn(['OPEN', 'RESOLVED']) status?: 'OPEN' | 'RESOLVED';
}

export class ResolveGroupReportDto {
  @IsOptional() @IsBoolean() hideMessage?: boolean;
  @IsOptional() @IsString() @MaxLength(REPORT_REASON_MAX) note?: string;
}

export class SendGroupEmailDto {
  /** A new key per sending (the page makes it): the same key never sends twice. */
  @IsString() @Length(8, 128) idempotencyKey: string;
  @IsString() @Length(EMAIL_SUBJECT_MIN, EMAIL_SUBJECT_MAX) subject: string;
  @IsString() @Length(EMAIL_BODY_MIN, EMAIL_BODY_MAX) body: string;
  /** Chosen members only (none: every member). */
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_ADD_AT_ONCE) @IsUUID('all', { each: true }) recipientUserIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_EMAIL_ATTACHMENTS) @IsUUID('all', { each: true }) attachmentIds?: string[];
}

export class EmailDetailQueryDto extends PageDto {
  @IsOptional() @IsIn(['PENDING', 'SENT', 'FAILED']) status?: 'PENDING' | 'SENT' | 'FAILED';
}
