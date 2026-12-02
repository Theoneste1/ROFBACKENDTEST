/**
 * The real Google client: Drive v3 and Sheets v4 over HTTPS with a service account (OAuth 2.0 JWT bearer flow, signed
 * with node:crypto — no Google SDK dependency). Scopes: drive (Shared Drive files, folders and sharing) and
 * spreadsheets.
 *
 * Reliability: every call is retried on 429 / 5xx / network failure with exponential backoff and jitter (Retry-After
 * honoured), at most MAX_ATTEMPTS times. Errors never carry the access token or the key; Google's own message is kept.
 */
import { createSign } from 'node:crypto';

import type { ServiceAccountKey } from './google-config.js';
import {
  FOLDER_MIME, GoogleApiError, ROW_KEY, SPREADSHEET_MIME,
  type CellValue, type DriveChange, type DriveFile, type DriveRole, type GoogleApi, type RowWrite, type SpreadsheetTab,
} from './google-api.js';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPES = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets';
const FILE_FIELDS = 'id,name,mimeType,webViewLink,parents,appProperties';
const MAX_ATTEMPTS = 5;
const ROWS_PER_CALL = 500;

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Buffer }) => Promise<{
  status: number; headers: { get(name: string): string | null }; text(): Promise<string>;
}>;

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** Drive query literal: backslash and single quote escaped. */
export const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export class GoogleRestClient implements GoogleApi {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly key: ServiceAccountKey,
    private readonly fetchFn: FetchLike = fetch as unknown as FetchLike,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  serviceAccountEmail(): string {
    return this.key.client_email;
  }

  // ── Auth ───────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The signed JWT assertion for the token endpoint (exported for the unit test). */
  assertion(nowSeconds = Math.floor(Date.now() / 1000)): string {
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({
      iss: this.key.client_email, scope: SCOPES, aud: this.key.token_uri ?? 'https://oauth2.googleapis.com/token',
      iat: nowSeconds, exp: nowSeconds + 3600,
    }));
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    return `${header}.${claims}.${b64url(signer.sign(this.key.private_key))}`;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const body = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${this.assertion()}`;
    const res = await this.raw('POST', this.key.token_uri ?? 'https://oauth2.googleapis.com/token', { 'Content-Type': 'application/x-www-form-urlencoded' }, body);
    const json = JSON.parse(res.text) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new GoogleApiError(401, 'NO_ACCESS_TOKEN', 'Google did not return an access token for the service account.');
    this.token = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
    return json.access_token;
  }

  // ── HTTP with retry ────────────────────────────────────────────────────────────────────────────────────────────

  private async raw(method: string, url: string, headers: Record<string, string>, body?: string | Buffer): Promise<{ status: number; text: string; location: string | null }> {
    let lastErr: GoogleApiError | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let status = 0, text = '', location: string | null = null, retryAfter: string | null = null;
      try {
        const res = await this.fetchFn(url, { method, headers, body });
        status = res.status; text = await res.text(); location = res.headers.get('location'); retryAfter = res.headers.get('retry-after');
      } catch (e) {
        status = 0; text = JSON.stringify({ error: { message: `Network error: ${(e as Error).message}`.slice(0, 200), status: 'NETWORK' } });
      }
      if (status >= 200 && status < 300) return { status, text, location };
      lastErr = toError(status, text);
      if (!lastErr.retryable || attempt === MAX_ATTEMPTS) throw lastErr;
      const wait = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.min(30_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
      await this.sleep(wait);
    }
    throw lastErr!;
  }

  private async call<T>(method: string, url: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    const token = await this.accessToken();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...extraHeaders };
    let payload: string | undefined;
    if (body !== undefined) { headers['Content-Type'] = 'application/json; charset=utf-8'; payload = JSON.stringify(body); }
    const res = await this.raw(method, url, headers, payload);
    return (res.text ? JSON.parse(res.text) : {}) as T;
  }

  // ── Drive ──────────────────────────────────────────────────────────────────────────────────────────────────────

  async getSharedDrive(driveId: string) {
    return this.call<{ id: string; name: string }>('GET', `${DRIVE}/drives/${encodeURIComponent(driveId)}?fields=id,name`);
  }

  private async listFiles(driveId: string, query: string): Promise<DriveFile[]> {
    const params = new URLSearchParams({
      q: query, driveId, corpora: 'drive', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true',
      fields: `files(${FILE_FIELDS})`, pageSize: '10',
    });
    return (await this.call<{ files?: DriveFile[] }>('GET', `${DRIVE}/files?${params}`)).files ?? [];
  }

  async findFolder(driveId: string, parentId: string, name: string) {
    const files = await this.listFiles(driveId, `name = ${q(name)} and ${q(parentId)} in parents and mimeType = '${FOLDER_MIME}' and trashed = false`);
    return files[0] ?? null;
  }

  async createFolder(driveId: string, parentId: string, name: string) {
    return this.call<DriveFile>('POST', `${DRIVE}/files?supportsAllDrives=true&fields=${FILE_FIELDS}`, { name, mimeType: FOLDER_MIME, parents: [parentId] });
  }

  async findFileByAppProperty(driveId: string, key: string, value: string) {
    const files = await this.listFiles(driveId, `appProperties has { key=${q(key)} and value=${q(value)} } and trashed = false`);
    return files[0] ?? null;
  }

  async getFile(fileId: string) {
    try {
      const f = await this.call<DriveFile & { trashed?: boolean }>('GET', `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${FILE_FIELDS},trashed`);
      return f.trashed ? null : f;
    } catch (e) {
      if (e instanceof GoogleApiError && e.status === 404) return null;
      throw e;
    }
  }

  async uploadFile(_driveId: string, parentId: string, name: string, mimeType: string, data: Buffer, appProperties: Record<string, string>) {
    // Resumable upload (any size): the metadata first, then the bytes to the session URL Google returns.
    const token = await this.accessToken();
    const start = await this.raw('POST', `${UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=${FILE_FIELDS}`, {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8', 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(data.length),
    }, JSON.stringify({ name, mimeType, parents: [parentId], appProperties }));
    if (!start.location) throw new GoogleApiError(502, 'NO_UPLOAD_SESSION', 'Google did not open an upload session.');
    const done = await this.raw('PUT', start.location, { 'Content-Type': mimeType, 'Content-Length': String(data.length) }, data);
    return JSON.parse(done.text) as DriveFile;
  }

  async createSpreadsheetFile(_driveId: string, parentId: string, name: string, appProperties: Record<string, string>) {
    return this.call<DriveFile>('POST', `${DRIVE}/files?supportsAllDrives=true&fields=${FILE_FIELDS}`, { name, mimeType: SPREADSHEET_MIME, parents: [parentId], appProperties });
  }

  async addPermission(fileId: string, email: string, role: DriveRole, notify: boolean, message?: string) {
    const params = new URLSearchParams({ supportsAllDrives: 'true', sendNotificationEmail: String(notify), fields: 'id' });
    if (notify && message) params.set('emailMessage', message);
    const r = await this.call<{ id: string }>('POST', `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?${params}`, { type: 'user', role, emailAddress: email });
    return r.id;
  }

  async removePermission(fileId: string, permissionId: string) {
    try {
      await this.call('DELETE', `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`);
    } catch (e) {
      if (e instanceof GoogleApiError && e.status === 404) return;   // already gone
      throw e;
    }
  }

  async getStartPageToken(driveId: string) {
    return (await this.call<{ startPageToken: string }>('GET', `${DRIVE}/changes/startPageToken?driveId=${encodeURIComponent(driveId)}&supportsAllDrives=true`)).startPageToken;
  }

  async listChanges(driveId: string, pageToken: string) {
    const params = new URLSearchParams({
      pageToken, driveId, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true', pageSize: '1000',
      fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,file(mimeType))',
    });
    const r = await this.call<{ changes?: Array<{ fileId: string; removed?: boolean; file?: { mimeType?: string } }>; nextPageToken?: string; newStartPageToken?: string }>('GET', `${DRIVE}/changes?${params}`);
    const changes: DriveChange[] = (r.changes ?? []).map((c) => ({ fileId: c.fileId, removed: !!c.removed, mimeType: c.file?.mimeType }));
    return { changes, nextPageToken: r.nextPageToken, newStartPageToken: r.newStartPageToken };
  }

  // ── Sheets ─────────────────────────────────────────────────────────────────────────────────────────────────────

  async getTabs(spreadsheetId: string): Promise<SpreadsheetTab[]> {
    const r = await this.call<{ sheets?: Array<{ properties: SpreadsheetTab }> }>('GET', `${SHEETS}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`);
    return (r.sheets ?? []).map((s) => ({ sheetId: s.properties.sheetId, title: s.properties.title }));
  }

  async batchUpdate(spreadsheetId: string, requests: object[]) {
    if (!requests.length) return [];
    const r = await this.call<{ replies?: Array<Record<string, any>> }>('POST', `${SHEETS}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { requests });
    return r.replies ?? [];
  }

  async getValues(spreadsheetId: string, range: string) {
    const params = new URLSearchParams({ valueRenderOption: 'FORMULA', dateTimeRenderOption: 'FORMATTED_STRING', majorDimension: 'ROWS' });
    const r = await this.call<{ values?: CellValue[][] }>('GET', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${params}`);
    return r.values ?? [];
  }

  async updateValues(spreadsheetId: string, range: string, values: Array<Array<CellValue | null>>, input: 'RAW' | 'USER_ENTERED') {
    await this.call('PUT', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=${input}`, { range, majorDimension: 'ROWS', values });
  }

  async updateRowsByKey(spreadsheetId: string, rows: RowWrite[], input: 'RAW' | 'USER_ENTERED') {
    const missing: string[] = [];
    for (let i = 0; i < rows.length; i += ROWS_PER_CALL) {
      const chunk = rows.slice(i, i + ROWS_PER_CALL);
      const r = await this.call<{ responses?: Array<{ updatedRange?: string; updatedCells?: number }> }>(
        'POST', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchUpdateByDataFilter`, {
          valueInputOption: input,
          data: chunk.map((row) => ({
            dataFilter: { developerMetadataLookup: { metadataKey: ROW_KEY, metadataValue: row.key, locationType: 'ROW' } },
            majorDimension: 'ROWS', values: [row.values],
          })),
        });
      const responses = r.responses ?? [];
      chunk.forEach((row, j) => { if (!responses[j]?.updatedRange) missing.push(row.key); });
    }
    return { missing };
  }
}

function toError(status: number, text: string): GoogleApiError {
  let message = `Google answered ${status}.`;
  let reason = 'UNKNOWN';
  let location: string | null = null;
  try {
    const e = (JSON.parse(text) as { error?: { message?: string; status?: string; errors?: Array<{ reason?: string; location?: string }> } | string; error_description?: string }).error;
    if (typeof e === 'string') { reason = e; }
    else if (e) { message = (e.message ?? message).slice(0, 500); reason = e.errors?.[0]?.reason ?? e.status ?? reason; location = e.errors?.[0]?.location ?? null; }
  } catch { /* not JSON: keep the generic message (never echo bodies, they may hold request data) */ }
  return new GoogleApiError(status, reason, message, location);
}
