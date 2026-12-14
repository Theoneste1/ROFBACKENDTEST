/**
 * Google Contacts sync (owner 2026-12-14): configuration, read from the server environment only (never the database,
 * the website, logs or GitHub). See docs/google-contacts/SETUP.md.
 *
 *   GOOGLE_CONTACTS_ENABLED        "true" turns the feature on (off by default; capability googleContacts).
 *   GOOGLE_CONTACTS_CLIENT_ID      the OAuth client (Web application) of the ROF Google Cloud project, consent screen Internal.
 *   GOOGLE_CONTACTS_CLIENT_SECRET  its secret.
 *   GOOGLE_CONTACTS_REDIRECT_URI   https://<backend>/api/v1/google-contacts/oauth/callback (registered on the client).
 *   GOOGLE_CONTACTS_ACCOUNT        the ONE Google account whose contacts are synchronised; any other account is refused.
 *   GOOGLE_CONTACTS_TOKEN_KEY      32 random bytes, base64: encrypts the stored refresh token (AES-256-GCM).
 */
import { HttpStatus } from '@nestjs/common';

import { AppError } from '../common/errors/app-error.js';

interface ConfigReader { get(key: string): unknown }
const str = (c: ConfigReader, k: string) => String(c.get(k) ?? '').trim();

/** The only permission the integration asks Google for, besides the account's e-mail (to show and check which account). */
export const CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts';
export const OAUTH_SCOPES = ['openid', 'email', CONTACTS_SCOPE];

export const REQUIRED_SETTINGS = [
  'GOOGLE_CONTACTS_CLIENT_ID', 'GOOGLE_CONTACTS_CLIENT_SECRET', 'GOOGLE_CONTACTS_REDIRECT_URI', 'GOOGLE_CONTACTS_ACCOUNT', 'GOOGLE_CONTACTS_TOKEN_KEY',
] as const;

export function contactsEnabled(c: ConfigReader): boolean {
  return str(c, 'GOOGLE_CONTACTS_ENABLED').toLowerCase() === 'true';
}

/** Every route answers 404 FEATURE_DISABLED while the feature is off. */
export function assertContactsEnabled(c: ConfigReader): void {
  if (!contactsEnabled(c)) {
    throw new AppError(HttpStatus.NOT_FOUND, 'FEATURE_DISABLED', 'The Google Contacts sync is switched off on this server (GOOGLE_CONTACTS_ENABLED).');
  }
}

/** The settings still missing (names only, never values). */
export function missingSettings(c: ConfigReader): string[] {
  return REQUIRED_SETTINGS.filter((k) => !str(c, k));
}

export interface ContactsSettings { clientId: string; clientSecret: string; redirectUri: string; account: string; tokenKey: Buffer }

export function contactsSettings(c: ConfigReader): ContactsSettings {
  const missing = missingSettings(c);
  if (missing.length) {
    throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'GOOGLE_CONTACTS_NOT_CONFIGURED',
      `The Google Contacts sync is not set up on this server yet: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. See docs/google-contacts/SETUP.md.`);
  }
  const tokenKey = Buffer.from(str(c, 'GOOGLE_CONTACTS_TOKEN_KEY'), 'base64');
  if (tokenKey.length !== 32) {
    throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'GOOGLE_CONTACTS_NOT_CONFIGURED', 'GOOGLE_CONTACTS_TOKEN_KEY must be 32 bytes, base64 (openssl rand -base64 32).');
  }
  return {
    clientId: str(c, 'GOOGLE_CONTACTS_CLIENT_ID'), clientSecret: str(c, 'GOOGLE_CONTACTS_CLIENT_SECRET'),
    redirectUri: str(c, 'GOOGLE_CONTACTS_REDIRECT_URI'), account: str(c, 'GOOGLE_CONTACTS_ACCOUNT').toLowerCase(), tokenKey,
  };
}

/** The Workspace domain of the account (the consent page only offers accounts of that domain). */
export const accountDomain = (account: string) => account.split('@')[1] ?? '';
