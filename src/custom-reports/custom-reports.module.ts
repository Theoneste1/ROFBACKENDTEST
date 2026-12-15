import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { RegistrationDataModule } from '../registration-data/registration-data.module.js';
import { CustomReportsController } from './custom-reports.controller.js';
import { CustomReportsService } from './custom-reports.service.js';

@Module({
  imports: [AuthModule, RegistrationDataModule],
  controllers: [CustomReportsController],
  providers: [CustomReportsService],
})
export class CustomReportsModule {}
