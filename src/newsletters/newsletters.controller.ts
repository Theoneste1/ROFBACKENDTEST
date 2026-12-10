import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import { CreateNewsletterDto, PreviewNewsletterDto, UpdateNewsletterDto } from './newsletters.dto.js';
import { NewslettersService } from './newsletters.service.js';

/** Newsletters (owner 2026-12-10): drafts, for the Super Administrator only (owner: "accessible under Super-Admin"). */
@ApiTags('Admin · Newsletters')
@Controller('admin/newsletters')
@Roles('SUPER_ADMIN')
export class NewslettersController {
  constructor(private readonly service: NewslettersService) {}

  @Get()
  list() {
    return this.service.list();
  }

  /** A new draft from a template ("year-2026" or "blank"). */
  @Post()
  create(@Body() body: CreateNewsletterDto, @CurrentUser() user: AuthUser) {
    return this.service.create(body, user);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  /** Save the draft (the whole newsletter; 400 NEWSLETTER_INVALID, 409 NEWSLETTER_CHANGED). */
  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateNewsletterDto, @CurrentUser() user: AuthUser) {
    return this.service.update(id, body, user);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.service.remove(id, user);
  }

  /** The e-mail from the page's current sections (not saved): { html, text }. */
  @Post(':id/preview')
  @HttpCode(HttpStatus.OK)
  preview(@Param('id', ParseUUIDPipe) id: string, @Body() body: PreviewNewsletterDto) {
    return this.service.preview(id, body.content);
  }

  /** Upload a photo (JPEG, PNG or WebP, at most 5 MB; the page resizes and tints it first). */
  @Post(':id/images')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('NEWSLETTER_IMAGE', 1)))
  addImage(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.service.addImage(id, file, user);
  }

  @Get(':id/images/:fileId')
  image(@Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    return this.service.sendImage(id, fileId, res);
  }
}
