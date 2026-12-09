import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';

import {
  AdminCompetitionRegistrationsController, AdminCompetitionResourcesController, CompetitionPublicResourcesController, CompetitionResourcesController,
  CompetitionsPublicController,
} from './competitions.controller.js';
import { CompetitionCoordinatorAccountsService } from './coordinator-accounts.service.js';
import { CompetitionRegistrationsService } from './registrations.service.js';
import { CompetitionResourcesService } from './resources.service.js';

/**
 * Competitions (owner 2026-12-08): public school registration per edition, its review by staff, and competition
 * resources. Prisma, audit, storage, banking, notifications and permissions come from global modules.
 */
@Module({
  controllers: [
    CompetitionsPublicController, AdminCompetitionRegistrationsController, CompetitionResourcesController, CompetitionPublicResourcesController,
    AdminCompetitionResourcesController,
  ],
  imports: [AuthModule],
  providers: [CompetitionRegistrationsService, CompetitionResourcesService, CompetitionCoordinatorAccountsService],
})
export class CompetitionsModule {}
