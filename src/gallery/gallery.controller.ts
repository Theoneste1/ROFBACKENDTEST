/** The Gallery (owner 2027-01-02): see gallery.service.ts. */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { uploadOptions } from '../common/storage/upload-options.js';
import { CreateGalleryPhotoDto, UpdateGalleryPhotoDto } from './gallery.dto.js';
import { GalleryService } from './gallery.service.js';

@ApiTags('Public site')
@Controller('public/gallery')
export class PublicGalleryController {
  constructor(private readonly service: GalleryService) {}

  /** Every Gallery photo, by year (newest first). No sign-in. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get()
  list() {
    return this.service.publicGallery();
  }

  /** A Gallery photo's image. No sign-in. */
  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Get(':id/photo')
  async photo(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    await this.service.sendPhoto(id, res);
  }
}

@ApiTags('Admin · Gallery')
@Controller('admin/gallery')
export class AdminGalleryController {
  constructor(private readonly service: GalleryService) {}

  /** Every photo with its order and dates (settings.manage: Administrators). */
  @Get()
  @RequirePermission('settings.manage')
  list() {
    return this.service.adminGallery();
  }

  /** Add a photo (JPEG, PNG or WebP, at most 10 MB) with its title, year, place and caption. */
  @Post()
  @RequirePermission('settings.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadOptions('GALLERY_PHOTO', 1)))
  add(@UploadedFile() file: Express.Multer.File | undefined, @Body() body: CreateGalleryPhotoDto, @CurrentUser() user: AuthUser) {
    return this.service.add(file, body, user);
  }

  /** Change a photo's title, year, place, caption or order. */
  @Patch(':id')
  @RequirePermission('settings.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateGalleryPhotoDto, @CurrentUser() user: AuthUser) {
    return this.service.update(id, body, user);
  }

  /** Remove a photo from the Gallery. */
  @Delete(':id')
  @RequirePermission('settings.manage')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.service.remove(id, user);
  }
}
