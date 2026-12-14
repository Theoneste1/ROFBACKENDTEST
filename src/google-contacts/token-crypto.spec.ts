/** Google Contacts sync: the stored Google authorisation is encrypted; a wrong key or a changed byte never decrypts. */
import { randomBytes } from 'crypto';

import { decryptSecret, encryptSecret, randomToken, sha256b64url } from './token-crypto.js';

describe('Google Contacts: token encryption', () => {
  const key = randomBytes(32);
  it('round trip; a new random IV every time (the same token never encrypts the same way)', () => {
    const a = encryptSecret('1//refresh-token', key);
    expect(decryptSecret(a, key)).toBe('1//refresh-token');
    expect(encryptSecret('1//refresh-token', key)).not.toBe(a);
    expect(a).not.toContain('refresh');
  });
  it('a wrong key, a changed byte or another format: refused', () => {
    const a = encryptSecret('secret', key);
    expect(() => decryptSecret(a, randomBytes(32))).toThrow();
    const parts = a.split('.');
    parts[3] = Buffer.from('x' + Buffer.from(parts[3], 'base64url').toString('latin1').slice(1), 'latin1').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
    expect(() => decryptSecret('plain-text', key)).toThrow();
    expect(() => encryptSecret('x', randomBytes(16))).toThrow();
  });
  it('OAuth state and PKCE: random, URL-safe; the challenge is the S256 of the verifier', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    expect(sha256b64url('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGgSKS4-cM');   // RFC 7636 example
  });
});
