import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { CampInvitationsModule } from '../camp-invitations/camp-invitations.module.js';
import { RegistrationDataModule } from '../registration-data/registration-data.module.js';
import { CustomReportsController } from './custom-reports.controller.js';
import { CustomReportsService } from './custom-reports.service.js';

@Module({
  imports: [AuthModule, RegistrationDataModule, CampInvitationsModule],
  controllers: [CustomReportsController],
  providers: [CustomReportsService],
})
export class CustomReportsModule {}
