import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { MarksReportsModule } from '../marks-reports/marks-reports.module.js';
import { DriveFoldersService } from './drive-folders.service.js';
import { GoogleClient } from './google-client.js';
import { GoogleWorkspaceController } from './google-workspace.controller.js';
import { GoogleWorkspaceEnabledGuard } from './google-workspace.guard.js';
import { GoogleWorkspaceService } from './google-workspace.service.js';
import { PaperCopyService } from './paper-copy.service.js';
import { CampSelectionController } from './camp-selection.controller.js';
import { CampSelectionService } from './camp-selection.service.js';
import { SheetNoticeController } from './sheet-notice.controller.js';
import { SheetSyncService } from './sheet-sync.service.js';
import { StudentChangeController } from './student-change.controller.js';
import { StudentChangeService } from './student-change.service.js';
import { UsersModule } from '../users/users.module.js';
import { SheetWriterService } from './sheet-writer.service.js';

/** Google Workspace integration (2027-01): Shared Drive, Google Sheets, collaborators. See docs/google-workspace/. */
@Module({
  imports: [AuthModule, MarksReportsModule, UsersModule],
  controllers: [GoogleWorkspaceController, CampSelectionController, SheetNoticeController, StudentChangeController],
  providers: [GoogleClient, DriveFoldersService, SheetWriterService, GoogleWorkspaceService, GoogleWorkspaceEnabledGuard, PaperCopyService, CampSelectionService, SheetSyncService, StudentChangeService],
  exports: [GoogleClient, SheetWriterService, PaperCopyService, SheetSyncService, CampSelectionService],
})
export class GoogleWorkspaceModule {}
