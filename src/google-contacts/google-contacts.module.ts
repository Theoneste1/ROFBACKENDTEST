import { Module } from '@nestjs/common';

import { GoogleContactsClient } from './google-contacts.client.js';
import { GoogleContactsController, GoogleContactsEnabledGuard, GoogleContactsOAuthController } from './google-contacts.controller.js';
import { GoogleContactsService } from './google-contacts.service.js';

/** Google Contacts sync (owner 2026-12-14): the owner's Google Workspace account and the dry run (PR 1). */
@Module({
  controllers: [GoogleContactsController, GoogleContactsOAuthController],
  providers: [GoogleContactsService, GoogleContactsClient, GoogleContactsEnabledGuard],
  exports: [GoogleContactsService],
})
export class GoogleContactsModule {}
