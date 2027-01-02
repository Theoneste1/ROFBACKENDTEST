import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';

/**
 * How recipients are selected for a bulk send.
 *
 * EXPLICIT  – caller provides a list of user IDs.
 * ROLE      – all users with a given role.
 * DIVISION  – all students in a division (Junior or Senior).
 * SCHOOL    – all students in a given school.
 * ALL       – every active, approved user on the platform.
 */
export enum RecipientMode {
  EXPLICIT = 'EXPLICIT',
  ROLE     = 'ROLE',
  DIVISION = 'DIVISION',
  SCHOOL   = 'SCHOOL',
  ALL      = 'ALL',
  /** An e-mail group (owner 2027-01-02: "in the e-mail, add the group too"): its members, LMS accounts and typed addresses. */
  GROUP    = 'GROUP',
}

/**
 * The roles a bulk e-mail can go to, and the e-mail user list filters by (owner 2026-12-27: "I should be able to email
 * any role"). The Super Administrator account is never a group recipient (kept out of every list).
 */
export const EMAIL_RECIPIENT_ROLES = ['STUDENT', 'TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN'] as const;
export const EMAIL_RECIPIENT_ROLES_TEXT = 'STUDENT, TEACHER, MENTOR, HEAD_COACH, ROF_STAFF or ADMIN';

export class SendEmailDto {
  /**
   * Documents to attach (owner 2026-12-23): ids from POST /admin/email/attachments, uploaded by the sender. At most 5;
   * PDF, Word, PowerPoint or pictures, 10 MB each (the e-mail attachment rules).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5, { message: 'Attach at most 5 documents.' })
  @IsUUID('all', { each: true })
  attachmentIds?: string[];

  /**
   * Idempotency key supplied by the caller.
   * Re-submitting the same key returns the existing job rather than
   * dispatching duplicate messages. Use a UUID or a stable hash.
   */
  @IsString()
  @Length(8, 128)
  idempotencyKey: string;

  @IsEnum(RecipientMode)
  recipientMode: RecipientMode;

  /**
   * Required when recipientMode is EXPLICIT.
   * Maximum 500 recipients per request.
   */
  @ValidateIf((o) => o.recipientMode === RecipientMode.EXPLICIT)
  @IsArray()
  @ArrayMinSize(1, { message: 'At least one recipient user ID is required.' })
  @ArrayMaxSize(500, { message: 'Maximum 500 explicit recipients per request.' })
  @IsUUID('all', { each: true, message: 'Each recipient must be a valid user ID (UUID).' })
  recipientUserIds?: string[];

  /**
   * Required when recipientMode is ROLE.
   * Valid values: EMAIL_RECIPIENT_ROLES (every role but the Super Administrator).
   */
  @ValidateIf((o) => o.recipientMode === RecipientMode.ROLE)
  @IsString()
  @IsEnum(EMAIL_RECIPIENT_ROLES, {
    message: `recipientRole must be ${EMAIL_RECIPIENT_ROLES_TEXT}.`,
  })
  recipientRole?: string;

  /**
   * Required when recipientMode is DIVISION.
   */
  @ValidateIf((o) => o.recipientMode === RecipientMode.DIVISION)
  @IsUUID()
  recipientDivisionId?: string;

  /**
   * Required when recipientMode is SCHOOL.
   */
  @ValidateIf((o) => o.recipientMode === RecipientMode.SCHOOL)
  @IsUUID()
  recipientSchoolId?: string;

  /**
   * Required when recipientMode is GROUP: one of the e-mail groups (Predefined e-mails → Groups).
   */
  @ValidateIf((o) => o.recipientMode === RecipientMode.GROUP)
  @IsUUID()
  recipientGroupId?: string;

  @IsString()
  @Length(2, 200)
  @Transform(({ value }: { value: string }) => value?.trim())
  subject: string;

  /**
   * Plain-text message body.
   * HTML is intentionally not supported to reduce XSS risk and simplify
   * the implementation. Add HTML support here when needed.
   */
  @IsString()
  @Length(5, 10_000)
  @Transform(({ value }: { value: string }) => value?.trim())
  body: string;
}
