/**
 * Google Contacts sync: gives the service the Google client — the real one built from the OAuth client settings, or
 * (automated tests only, NODE_ENV=test) the in-memory fake installed with useForTests().
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { contactsSettings } from './google-contacts.config.js';
import type { PeopleApi } from './people-api.js';
import { PeopleRestClient } from './people-rest.client.js';

@Injectable()
export class GoogleContactsClient {
  private testApi: PeopleApi | null = null;
  private real: { key: string; api: PeopleApi } | null = null;

  constructor(private readonly config: ConfigService) {}

  get(): PeopleApi {
    if (this.testApi) return this.testApi;
    const s = contactsSettings(this.config);
    const key = `${s.clientId}\n${s.clientSecret}`;
    if (this.real?.key !== key) this.real = { key, api: new PeopleRestClient(s.clientId, s.clientSecret) };
    return this.real.api;
  }

  useForTests(api: PeopleApi | null): void {
    if (String(this.config.get('NODE_ENV') ?? process.env.NODE_ENV) !== 'test') throw new Error('useForTests is for automated tests only.');
    this.testApi = api;
  }
}
