import { createVerify, generateKeyPairSync } from 'node:crypto';

import { assertRealDataGate, parseServiceAccountKey, realDataGateOpen } from './google-config.js';
import { GoogleApiError } from './google-api.js';
import { GoogleRestClient, q, type FetchLike } from './google-rest.client.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const KEY = { client_email: 'sync@rof-test.iam.gserviceaccount.com', private_key: privateKey };

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
function fakeFetch(replies: Reply[]) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string | Buffer }> = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, ...init });
    const r = url.includes('oauth2.googleapis.com/token') ? { status: 200, body: { access_token: 'tok-123', expires_in: 3600 } } : replies.shift() ?? { status: 200, body: {} };
    return { status: r.status, headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null }, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) };
  };
  return { fn, calls };
}
const noSleep = async () => undefined;

describe('Google REST client', () => {
  it('signs a valid RS256 JWT for the service account with the drive and spreadsheets scopes', () => {
    const jwt = new GoogleRestClient(KEY).assertion(1_700_000_000);
    const [h, c, s] = jwt.split('.');
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(claims).toMatchObject({ iss: KEY.client_email, aud: 'https://oauth2.googleapis.com/token', iat: 1_700_000_000, exp: 1_700_003_600 });
    expect(claims.scope.split(' ').sort()).toEqual(['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/spreadsheets']);
    const v = createVerify('RSA-SHA256'); v.update(`${h}.${c}`);
    expect(v.verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true);
  });

  it('every Drive call works in the Shared Drive (supportsAllDrives) with the bearer token; the token is fetched once', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { files: [] } }, { status: 200, body: { id: 'F1', name: 'x', mimeType: 'application/vnd.google-apps.folder' } }]);
    const c = new GoogleRestClient(KEY, fn, noSleep);
    expect(await c.findFolder('D1', 'P1', "O'Brien folder")).toBeNull();
    await c.createFolder('D1', 'P1', 'x');
    const api = calls.filter((x) => !x.url.includes('oauth2'));
    expect(calls.filter((x) => x.url.includes('oauth2'))).toHaveLength(1);
    expect(api.every((x) => x.headers.Authorization === 'Bearer tok-123')).toBe(true);
    expect(api.every((x) => x.url.includes('supportsAllDrives=true'))).toBe(true);
    expect(decodeURIComponent(api[0].url.replace(/\+/g, ' '))).toContain("name = 'O\\'Brien folder' and 'P1' in parents");
    expect(JSON.parse(String(api[1].body))).toEqual({ name: 'x', mimeType: 'application/vnd.google-apps.folder', parents: ['P1'] });
  });

  it('retries 429 and 5xx with backoff (Retry-After honoured), then succeeds', async () => {
    const waits: number[] = [];
    const { fn, calls } = fakeFetch([
      { status: 429, body: { error: { message: 'Rate limit', errors: [{ reason: 'rateLimitExceeded' }] } }, headers: { 'retry-after': '2' } },
      { status: 503, body: { error: { message: 'Backend Error' } } },
      { status: 200, body: { id: 'D1', name: 'ROF' } },
    ]);
    const c = new GoogleRestClient(KEY, fn, async (ms) => { waits.push(ms); });
    expect(await c.getSharedDrive('D1')).toEqual({ id: 'D1', name: 'ROF' });
    expect(calls.filter((x) => !x.url.includes('oauth2'))).toHaveLength(3);
    expect(waits[0]).toBe(2000);
    expect(waits[1]).toBeGreaterThanOrEqual(1000);
  });

  it('does not retry a 4xx; the error keeps Google\'s message and reason but never the token', async () => {
    const { fn, calls } = fakeFetch([{ status: 404, body: { error: { message: 'Shared drive not found: D9', errors: [{ reason: 'notFound' }] } } }]);
    const c = new GoogleRestClient(KEY, fn, noSleep);
    const e = await c.getSharedDrive('D9').catch((x) => x);
    expect(e).toBeInstanceOf(GoogleApiError);
    expect([e.status, e.reason, e.message, e.retryable]).toEqual([404, 'notFound', 'Shared drive not found: D9', false]);
    expect(JSON.stringify(e)).not.toContain('tok-123');
    expect(calls.filter((x) => !x.url.includes('oauth2'))).toHaveLength(1);
  });

  it('gives up after five attempts on persistent failures', async () => {
    const { fn } = fakeFetch(Array.from({ length: 6 }, () => ({ status: 500, body: { error: { message: 'boom' } } })));
    const e = await new GoogleRestClient(KEY, fn, noSleep).getSharedDrive('D1').catch((x) => x);
    expect([e.status, e.retryable]).toEqual([500, true]);
  });

  it('writes rows by their developer metadata and reports the keys that were not found', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { responses: [{ updatedRange: 'Students!A5:Z5', updatedCells: 3 }, {}] } }]);
    const r = await new GoogleRestClient(KEY, fn, noSleep).updateRowsByKey('S1', [{ key: 'sub-1', values: ['a', null, 3] }, { key: 'sub-2', values: ['b'] }], 'RAW');
    expect(r.missing).toEqual(['sub-2']);
    const body = JSON.parse(String(calls.find((x) => x.url.includes('batchUpdateByDataFilter'))!.body));
    expect(body.valueInputOption).toBe('RAW');
    expect(body.data[0]).toEqual({ dataFilter: { developerMetadataLookup: { metadataKey: 'rofSubmissionId', metadataValue: 'sub-1', locationType: 'ROW' } }, majorDimension: 'ROWS', values: [['a', null, 3]] });
  });

  it('shares with one named account, never "anyone"', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { id: 'perm-1' } }]);
    expect(await new GoogleRestClient(KEY, fn, noSleep).addPermission('F1', 'marker@example.org', 'writer', false)).toBe('perm-1');
    const call = calls.find((x) => x.url.includes('/permissions'))!;
    expect(JSON.parse(String(call.body))).toEqual({ type: 'user', role: 'writer', emailAddress: 'marker@example.org' });
    expect(call.url).toContain('sendNotificationEmail=false');
  });

  it('query literals are escaped', () => {
    expect(q("a'b\\c")).toBe("'a\\'b\\\\c'");
  });

  it('keeps the refused parameter (errors[0].location) so an invalid page token can be told from other errors', async () => {
    const { fn } = fakeFetch([{ status: 400, body: { error: { code: 400, message: 'Invalid Value', errors: [{ domain: 'global', reason: 'invalid', message: 'Invalid Value', locationType: 'parameter', location: 'pageToken' }] } } }]);
    const e = await new GoogleRestClient(KEY, fn, noSleep).listChanges('D1', 'stale').catch((x) => x);
    expect([e.status, e.reason, e.location, e.invalidPageToken]).toEqual([400, 'invalid', 'pageToken', true]);
  });

  it('only a refused page token counts as one — never authentication, permission, not-found, quota or server errors', () => {
    const err = (status: number, reason: string, message = 'x', location: string | null = null) => new GoogleApiError(status, reason, message, location);
    expect(err(400, 'invalid', 'Invalid Value', 'pageToken').invalidPageToken).toBe(true);
    expect(err(400, 'invalidPageToken').invalidPageToken).toBe(true);
    expect(err(410, 'gone', 'The page token has expired.').invalidPageToken).toBe(true);
    for (const e of [
      err(401, 'authError', 'Invalid Credentials'), err(403, 'insufficientFilePermissions', 'page token'), err(403, 'forbidden', 'x', 'pageToken'),
      err(404, 'notFound', 'Shared drive not found'), err(429, 'rateLimitExceeded'), err(500, 'backendError', 'page token'),
      err(400, 'badRequest', 'Invalid Value'), err(400, 'invalid', 'Invalid Value', 'driveId'),
    ]) expect([e.status, e.invalidPageToken]).toEqual([e.status, false]);
  });
});

describe('Google configuration', () => {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

  it('parses a base64 service account key; refuses anything else without echoing it', () => {
    expect(parseServiceAccountKey(enc({ ...KEY, project_id: 'p' })).client_email).toBe(KEY.client_email);
    expect(() => parseServiceAccountKey('not base64 json')).toThrow(/base64-encoded JSON/);
    expect(() => parseServiceAccountKey(enc({ client_email: 'x' }))).toThrow(/client_email and private_key/);
    try { parseServiceAccountKey(enc({ client_email: 'x', private_key: 'secret-value' })); } catch (e) { expect(String(e)).not.toContain('secret-value'); }
  });

  it('real data reaches Google from a production instance only after the data-protection review', () => {
    const cfg = (o: Record<string, string>) => ({ get: (k: string) => o[k] });
    expect(realDataGateOpen(cfg({}), 'development')).toBe(true);
    expect(realDataGateOpen(cfg({}), 'test')).toBe(true);
    expect(realDataGateOpen(cfg({}), 'production')).toBe(false);
    expect(realDataGateOpen(cfg({ GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED: 'yes' }), 'production')).toBe(false);
    expect(realDataGateOpen(cfg({ GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED: 'true' }), 'production')).toBe(true);
    expect(() => assertRealDataGate(cfg({}), 'production')).toThrow(/data-protection review/);
  });
});
