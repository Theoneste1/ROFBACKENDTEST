import { Module } from '@nestjs/common';

import { GoogleWorkspaceModule } from '../google-workspace/google-workspace.module.js';
import { PermissionOverridesModule } from '../permission-overrides/permission-overrides.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import {
  CampInvitationsController, MyCampInvitationsController, SchoolCampInvitationsController, SharedCampInvitationsController,
} from './camp-invitations.controller.js';
import { CampInvitationsService } from './camp-invitations.service.js';
import { CampLettersService } from './camp-letters.service.js';
import { CampMailerService } from './camp-mailer.service.js';
import { CampNoticesService } from './camp-notices.service.js';
import { CampPortalService } from './camp-portal.service.js';
import { CampPublishWorker } from './camp-publish.worker.js';
import { PublicCampListController } from './public-camp-list.controller.js';
import { PublicCampListService } from './public-camp-list.service.js';

/** December Camp management (owner 2026-12-06/10/11). */
@Module({
  imports: [GoogleWorkspaceModule, PermissionOverridesModule, SettingsModule],
  controllers: [CampInvitationsController, MyCampInvitationsController, SchoolCampInvitationsController, SharedCampInvitationsController, PublicCampListController],
  providers: [CampInvitationsService, CampLettersService, CampMailerService, CampNoticesService, CampPortalService, CampPublishWorker, PublicCampListService],
  // Reports open a camp report row's parental form and letter (owner 2026-12-26).
  exports: [CampInvitationsService, CampPortalService],
})
export class CampInvitationsModule {}
