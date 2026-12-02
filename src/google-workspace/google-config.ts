/**
 * Google Workspace configuration, read from the environment only (owner decision 6: credentials in Render environment
 * variables, never in the database, the frontend, Apps Script source, logs or GitHub).
 *
 *   GOOGLE_WORKSPACE_ENABLED                     "true" turns the integration on (off by default; capability googleWorkspace).
 *   GOOGLE_SERVICE_ACCOUNT_KEY_BASE64            the service account's JSON key, base64-encoded (one line).
 *   GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED    "true" only after ROF's legal and data-protection review (owner decision 7).
 *                                                Without it, an instance with NODE_ENV=production refuses to put student
 *                                                data or papers into Drive or share them. Development and test instances
 *                                                (dummy data only) are not gated.
 *   GOOGLE_SHEETS_NOTIFY_SECRET                  shared secret of the optional Apps Script change notice (HMAC-SHA256).
 *   GOOGLE_VERIFIED_EDITOR_DOMAIN                the ROF Workspace domain whose editor addresses Google reports reliably
 *                                                (default rwandaolympiadfoundation.org).
 */
import { HttpStatus } from '@nestjs/common';

import { AppError } from '../common/errors/app-error.js';

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface ConfigReader { get(key: string): unknown }

const str = (c: ConfigReader, k: string) => String(c.get(k) ?? '').trim();

export function googleWorkspaceEnabled(c: ConfigReader): boolean {
  return str(c, 'GOOGLE_WORKSPACE_ENABLED').toLowerCase() === 'true';
}

/** Parse the base64 JSON key. Never logs or returns the key in an error. */
export function parseServiceAccountKey(encoded: string): ServiceAccountKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY_BASE64 is not a base64-encoded JSON key.');
  }
  const k = parsed as Partial<ServiceAccountKey>;
  if (!k || typeof k.client_email !== 'string' || typeof k.private_key !== 'string' || !k.private_key.includes('PRIVATE KEY')) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY_BASE64 must hold a service account key (client_email and private_key).');
  }
  return { client_email: k.client_email, private_key: k.private_key, token_uri: k.token_uri };
}

export function verifiedEditorDomain(c: ConfigReader): string {
  return (str(c, 'GOOGLE_VERIFIED_EDITOR_DOMAIN') || 'rwandaolympiadfoundation.org').toLowerCase();
}

/** Owner decision 7: real student data reaches Google only after the data-protection review (production instances). */
export function realDataGateOpen(c: ConfigReader, nodeEnv = process.env.NODE_ENV): boolean {
  // NODE_ENV as the process sees it (like main.ts and settings.registry.ts).
  if (nodeEnv !== 'production') return true;
  return str(c, 'GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED').toLowerCase() === 'true';
}

export function assertRealDataGate(c: ConfigReader, nodeEnv = process.env.NODE_ENV): void {
  if (!realDataGateOpen(c, nodeEnv)) {
    throw new AppError(HttpStatus.FORBIDDEN, 'DATA_PROTECTION_REVIEW_PENDING',
      'Student records and papers cannot be put into Google Drive or shared yet: ROF\'s legal and data-protection review is not recorded as complete (GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED). Use a development or test instance with dummy data.');
  }
}

export function assertEnabled(c: ConfigReader): void {
  if (!googleWorkspaceEnabled(c)) {
    throw new AppError(HttpStatus.NOT_FOUND, 'FEATURE_DISABLED', 'The Google Workspace integration is switched off on this server (GOOGLE_WORKSPACE_ENABLED).');
  }
}
