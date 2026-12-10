import { Module } from '@nestjs/common';

import { GoogleWorkspaceModule } from '../google-workspace/google-workspace.module.js';
import { PermissionOverridesModule } from '../permission-overrides/permission-overrides.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { CampInvitationResponseController, CampInvitationsController, MyCampInvitationsController } from './camp-invitations.controller.js';
import { CampInvitationsService } from './camp-invitations.service.js';

/** Olympiad Camp Invitations (owner 2026-12-06). */
@Module({
  imports: [GoogleWorkspaceModule, PermissionOverridesModule, SettingsModule],
  controllers: [CampInvitationsController, CampInvitationResponseController, MyCampInvitationsController],
  providers: [CampInvitationsService],
})
export class CampInvitationsModule {}
