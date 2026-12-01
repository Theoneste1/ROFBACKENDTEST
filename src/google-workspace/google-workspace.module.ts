import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { MarksReportsModule } from '../marks-reports/marks-reports.module.js';
import { DriveFoldersService } from './drive-folders.service.js';
import { GoogleClient } from './google-client.js';
import { GoogleWorkspaceController } from './google-workspace.controller.js';
import { GoogleWorkspaceEnabledGuard } from './google-workspace.guard.js';
import { GoogleWorkspaceService } from './google-workspace.service.js';
import { PaperCopyService } from './paper-copy.service.js';
import { SheetWriterService } from './sheet-writer.service.js';

/** Google Workspace integration (2027-01): Shared Drive, Google Sheets, collaborators. See docs/google-workspace/. */
@Module({
  imports: [AuthModule, MarksReportsModule],
  controllers: [GoogleWorkspaceController],
  providers: [GoogleClient, DriveFoldersService, SheetWriterService, GoogleWorkspaceService, GoogleWorkspaceEnabledGuard, PaperCopyService],
  exports: [GoogleClient, SheetWriterService, PaperCopyService],
})
export class GoogleWorkspaceModule {}
