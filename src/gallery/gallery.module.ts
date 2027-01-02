import { Module } from '@nestjs/common';

import { AdminGalleryController, PublicGalleryController } from './gallery.controller.js';
import { GalleryService } from './gallery.service.js';

/** The Gallery (owner 2027-01-02). Prisma, Audit and Storage come from @Global() modules. */
@Module({
  controllers: [PublicGalleryController, AdminGalleryController],
  providers: [GalleryService],
})
export class GalleryModule {}
