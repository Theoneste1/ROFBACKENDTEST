import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { MarksReportsController } from './marks-reports.controller.js';
import { MarksReportsService } from './marks-reports.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MarksReportsController],
  providers: [MarksReportsService],
})
export class MarksReportsModule {}
