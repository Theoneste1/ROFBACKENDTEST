import { Module } from '@nestjs/common';

import { EmailModule } from '../email/email.module.js';
import { AdminCommunicationGroupsController, CommunicationGroupsController } from './communication-groups.controller.js';
import { CommunicationGroupsService } from './communication-groups.service.js';
import { GroupDiscussionsService } from './group-discussions.service.js';
import { GroupEmailsService } from './group-emails.service.js';

/** Communication Groups (owner 2026-12-13): groups, members, discussions, announcements, group e-mail. */
@Module({
  imports: [EmailModule],
  controllers: [AdminCommunicationGroupsController, CommunicationGroupsController],
  providers: [CommunicationGroupsService, GroupDiscussionsService, GroupEmailsService],
})
export class CommunicationGroupsModule {}
