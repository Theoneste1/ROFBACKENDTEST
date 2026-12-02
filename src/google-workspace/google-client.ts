/**
 * Gives the services the Google client: the real REST client built from GOOGLE_SERVICE_ACCOUNT_KEY_BASE64, created on
 * first use; 503 GOOGLE_NOT_CONFIGURED when the key is missing or invalid (the key itself is never echoed). Automated
 * tests (NODE_ENV=test only) install the in-memory fake with useForTests().
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AppError } from '../common/errors/app-error.js';
import type { GoogleApi } from './google-api.js';
import { parseServiceAccountKey } from './google-config.js';
import { GoogleRestClient } from './google-rest.client.js';

@Injectable()
export class GoogleClient {
  private api: GoogleApi | null = null;

  constructor(private readonly config: ConfigService) {}

  configured(): boolean {
    if (this.api) return true;
    return !!String(this.config.get('GOOGLE_SERVICE_ACCOUNT_KEY_BASE64') ?? '').trim();
  }

  get(): GoogleApi {
    if (this.api) return this.api;
    const encoded = String(this.config.get('GOOGLE_SERVICE_ACCOUNT_KEY_BASE64') ?? '').trim();
    if (!encoded) {
      throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'GOOGLE_NOT_CONFIGURED',
        'Google Workspace is not configured on this server: the service account key (GOOGLE_SERVICE_ACCOUNT_KEY_BASE64) is missing. See docs/google-workspace/SETUP.md.');
    }
    try {
      this.api = new GoogleRestClient(parseServiceAccountKey(encoded));
    } catch (e) {
      throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'GOOGLE_NOT_CONFIGURED', (e as Error).message);
    }
    return this.api;
  }

  /** Tests only: use this client instead of the real one. */
  useForTests(api: GoogleApi | null): void {
    if (String(this.config.get('NODE_ENV') ?? process.env.NODE_ENV) !== 'test') throw new Error('useForTests is for automated tests only.');
    this.api = api;
  }
}
