import { Module } from '@nestjs/common';

import { GoogleContactsApplyService } from './google-contacts-apply.service.js';
import { GoogleContactsClient } from './google-contacts.client.js';
import { GoogleContactsController, GoogleContactsEnabledGuard, GoogleContactsOAuthController } from './google-contacts.controller.js';
import { GoogleContactsService } from './google-contacts.service.js';

/** Google Contacts sync (owner 2026-12-14): the owner's Google Workspace account, the dry run (PR 1), apply / undo / automatic saving (PR 2). */
@Module({
  controllers: [GoogleContactsController, GoogleContactsOAuthController],
  providers: [GoogleContactsService, GoogleContactsApplyService, GoogleContactsClient, GoogleContactsEnabledGuard],
  exports: [GoogleContactsService],
})
export class GoogleContactsModule {}
