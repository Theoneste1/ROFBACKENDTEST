/**
 * Google Contacts sync: encryption of the stored Google authorisation (refresh token, PKCE verifier) with AES-256-GCM.
 * Stored as "v1.<iv>.<tag>.<ciphertext>" (base64url). A changed byte, a wrong key or another format fails to decrypt —
 * never returns a wrong value. The key lives only in the server environment (GOOGLE_CONTACTS_TOKEN_KEY).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

const ALGO = 'aes-256-gcm';

export function encryptSecret(plain: string, key: Buffer): string {
  if (key.length !== 32) throw new Error('The encryption key must be 32 bytes.');
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

export function decryptSecret(stored: string, key: Buffer): string {
  const [v, iv, tag, data] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Unknown format of a stored secret.');
  const decipher = createDecipheriv(ALGO, key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

/** A random URL-safe value (OAuth state, PKCE verifier). */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256b64url = (s: string) => createHash('sha256').update(s).digest('base64url');
export const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');
