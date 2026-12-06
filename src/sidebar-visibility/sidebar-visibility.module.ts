import { Module } from '@nestjs/common';

import { SidebarVisibilityController } from './sidebar-visibility.controller.js';
import { SidebarVisibilityService } from './sidebar-visibility.service.js';

@Module({
  controllers: [SidebarVisibilityController],
  providers: [SidebarVisibilityService],
})
export class SidebarVisibilityModule {}
