import { Module } from '@nestjs/common';

import { PermissionOverridesModule } from '../permission-overrides/permission-overrides.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { AdminPredefinedEmailsController, PredefinedEmailsController } from './predefined-emails.controller.js';
import { PredefinedEmailsService } from './predefined-emails.service.js';

/** Predefined e-mails (owner 2026-12-09). Prisma, Audit, Storage and Permission come from @Global() modules. */
@Module({
  imports: [PermissionOverridesModule, SettingsModule],
  controllers: [AdminPredefinedEmailsController, PredefinedEmailsController],
  providers: [PredefinedEmailsService],
})
export class PredefinedEmailsModule {}
