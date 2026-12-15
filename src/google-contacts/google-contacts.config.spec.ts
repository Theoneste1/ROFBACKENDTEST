/** Google Contacts sync: off by default; missing settings named (never their values); the encryption key checked. */
import { randomBytes } from 'crypto';

import { AppError } from '../common/errors/app-error.js';
import { accountDomain, assertContactsEnabled, contactsSettings, missingSettings } from './google-contacts.config.js';

const reader = (env: Record<string, string>) => ({ get: (k: string) => env[k] });
const full = {
  GOOGLE_CONTACTS_ENABLED: 'true', GOOGLE_CONTACTS_CLIENT_ID: 'cid', GOOGLE_CONTACTS_CLIENT_SECRET: 'secret-value',
  GOOGLE_CONTACTS_REDIRECT_URI: 'https://api.test/api/v1/google-contacts/oauth/callback', GOOGLE_CONTACTS_ACCOUNT: 'Theoneste.N@rwandaolympiadfoundation.org',
  GOOGLE_CONTACTS_TOKEN_KEY: randomBytes(32).toString('base64'),
};

describe('Google Contacts: configuration', () => {
  it('off unless GOOGLE_CONTACTS_ENABLED is "true": every route is a 404', () => {
    for (const v of [undefined, 'false', 'yes']) {
      try { assertContactsEnabled(reader(v === undefined ? {} : { GOOGLE_CONTACTS_ENABLED: v })); throw new Error('not refused'); } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        expect((e as AppError).getStatus()).toBe(404);
      }
    }
    expect(() => assertContactsEnabled(reader({ GOOGLE_CONTACTS_ENABLED: 'true' }))).not.toThrow();
  });
  it('missing settings are named, never shown with values', () => {
    expect(missingSettings(reader({ GOOGLE_CONTACTS_CLIENT_ID: 'cid' }))).toEqual(['GOOGLE_CONTACTS_CLIENT_SECRET', 'GOOGLE_CONTACTS_REDIRECT_URI', 'GOOGLE_CONTACTS_ACCOUNT', 'GOOGLE_CONTACTS_TOKEN_KEY']);
    try { contactsSettings(reader({ ...full, GOOGLE_CONTACTS_CLIENT_SECRET: '' })); } catch (e) {
      expect((e as AppError).message).toContain('GOOGLE_CONTACTS_CLIENT_SECRET');
      expect((e as AppError).message).not.toContain('cid');
    }
  });
  it('the account is compared in lower case; its domain limits the consent page; the key must be 32 bytes', () => {
    const s = contactsSettings(reader(full));
    expect(s.account).toBe('theoneste.n@rwandaolympiadfoundation.org');
    expect(accountDomain(s.account)).toBe('rwandaolympiadfoundation.org');
    expect(() => contactsSettings(reader({ ...full, GOOGLE_CONTACTS_TOKEN_KEY: randomBytes(16).toString('base64') }))).toThrow(/32 bytes/);
  });
});
