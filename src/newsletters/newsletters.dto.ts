import { IsDateString, IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';

import { TEMPLATES, type TemplateKey } from './newsletter-templates.js';

export class CreateNewsletterDto {
  @IsString() @Length(1, 120) title: string;
  /** What it starts from: the 2026 year-end letter, or a nearly empty one. */
  @IsIn(TEMPLATES) template: TemplateKey;
}

export class UpdateNewsletterDto {
  @IsOptional() @IsString() @Length(1, 120) title?: string;
  /** { subject, preheader, issueLabel, sections[] } (checked in full by the service: 400 NEWSLETTER_INVALID). */
  @IsObject() content: Record<string, unknown>;
  /** The version the page loaded (updatedAt); a newer save gives 409 NEWSLETTER_CHANGED. */
  @IsOptional() @IsDateString() expectedUpdatedAt?: string;
}

export class PreviewNewsletterDto {
  @IsObject() content: Record<string, unknown>;
}
