import { Injectable, type CanActivate } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { assertEnabled } from './google-config.js';

/** Every Google Workspace route answers 404 FEATURE_DISABLED while GOOGLE_WORKSPACE_ENABLED is not "true". */
@Injectable()
export class GoogleWorkspaceEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    assertEnabled(this.config);
    return true;
  }
}
