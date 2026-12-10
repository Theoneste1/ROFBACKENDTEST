import { Module } from '@nestjs/common';

import { GoogleWorkspaceModule } from '../google-workspace/google-workspace.module.js';
import { PermissionOverridesModule } from '../permission-overrides/permission-overrides.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { CampInvitationsController, MyCampInvitationsController, SchoolCampInvitationsController } from './camp-invitations.controller.js';
import { CampInvitationsService } from './camp-invitations.service.js';
import { CampLettersService } from './camp-letters.service.js';
import { CampMailerService } from './camp-mailer.service.js';
import { CampPortalService } from './camp-portal.service.js';
import { CampPublishWorker } from './camp-publish.worker.js';

/** December Camp management (owner 2026-12-06/10/11). */
@Module({
  imports: [GoogleWorkspaceModule, PermissionOverridesModule, SettingsModule],
  controllers: [CampInvitationsController, MyCampInvitationsController, SchoolCampInvitationsController],
  providers: [CampInvitationsService, CampLettersService, CampMailerService, CampPortalService, CampPublishWorker],
})
export class CampInvitationsModule {}
