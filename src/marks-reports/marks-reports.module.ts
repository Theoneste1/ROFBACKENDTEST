import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { CoachMarksReportsController, MarkingPaperFlagsController, MarksReportsController } from './marks-reports.controller.js';
import { MarksReportAccessService } from './marks-report-access.service.js';
import { MarksReportsService } from './marks-reports.service.js';
import { SubmissionFlagsService } from './submission-flags.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MarksReportsController, MarkingPaperFlagsController, CoachMarksReportsController],
  providers: [MarksReportsService, SubmissionFlagsService, MarksReportAccessService],
  // The Google Workspace integration reads the same report rows (sheet generation) and decides mark changes.
  exports: [MarksReportsService, SubmissionFlagsService, MarksReportAccessService],
})
export class MarksReportsModule {}
