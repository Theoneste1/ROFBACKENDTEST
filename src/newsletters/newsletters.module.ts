import { Module } from '@nestjs/common';

import { SettingsModule } from '../settings/settings.module.js';
import { NewslettersController } from './newsletters.controller.js';
import { NewslettersService } from './newsletters.service.js';

/** Newsletters (owner 2026-12-10). Prisma, Audit and Storage come from @Global() modules. */
@Module({
  imports: [SettingsModule],
  controllers: [NewslettersController],
  providers: [NewslettersService],
})
export class NewslettersModule {}
