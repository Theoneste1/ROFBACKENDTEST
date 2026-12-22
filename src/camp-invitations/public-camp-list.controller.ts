/** The public December Camp list (owner 2026-12-22): see public-camp-list.service.ts. No sign-in. */
import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { Public } from '../common/decorators/public.decorator.js';
import { PublicCampListQueryDto, PublicCampListService } from './public-camp-list.service.js';

@ApiTags('Public site')
@Controller('public/camp-list')
export class PublicCampListController {
  constructor(private readonly service: PublicCampListService) {}

  /** The year's camp list (default: this year). No sign-in. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get()
  list(@Query() q: PublicCampListQueryDto) {
    return this.service.list(q.year);
  }

  /** A listed student's picture, when the student shows it. No sign-in. */
  @Public()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Get('pictures/:id')
  async picture(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    await this.service.picture(id, res);
  }
}
