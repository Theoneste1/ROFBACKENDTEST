/**
 * Google Contacts sync: the real Google client over HTTPS — OAuth 2.0 (authorization code with PKCE, refresh, revoke),
 * the OpenID account (to check WHICH account was connected) and the People API contact list. Retries 429 / 5xx / network
 * errors with back-off (Retry-After honoured), at most MAX_ATTEMPTS times. Errors never carry a token or the secret;
 * Google's own short message is kept. "invalid_grant" means the stored authorisation is gone: reconnect.
 */
import { CONTACTS_SCOPE } from './google-contacts.config.js';
import { PeopleApiError, type GoogleAccount, type GooglePerson, type GoogleTokens, type PeopleApi, type PeoplePage } from './people-api.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const PEOPLE = 'https://people.googleapis.com/v1';
const MAX_ATTEMPTS = 5;
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string>; headers: { get(n: string): string | null } }>;

function toError(status: number, text: string): PeopleApiError & { retryable: boolean } {
  let code = `HTTP_${status}`, message = text.slice(0, 200);
  try {
    const j = JSON.parse(text) as { error?: string | { message?: string; status?: string }; error_description?: string };
    if (typeof j.error === 'string') { code = j.error; message = j.error_description ?? j.error; }
    else if (j.error) { code = j.error.status ?? code; message = j.error.message ?? message; }
  } catch { /* not JSON */ }
  const reconnect = code === 'invalid_grant' || status === 401;
  const err = new PeopleApiError(status, code, `Google: ${message}`, reconnect) as PeopleApiError & { retryable: boolean };
  err.retryable = status === 0 || status === 429 || status >= 500;
  return err;
}

export class PeopleRestClient implements PeopleApi {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly fetchFn: Fetch = fetch as unknown as Fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async raw(method: string, url: string, headers: Record<string, string>, body?: string): Promise<string> {
    let last: (PeopleApiError & { retryable: boolean }) | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let status = 0, text = '', retryAfter: string | null = null;
      try {
        const res = await this.fetchFn(url, { method, headers, body });
        status = res.status; text = await res.text(); retryAfter = res.headers.get('retry-after');
      } catch (e) {
        text = JSON.stringify({ error: { message: `Network error: ${(e as Error).message}`.slice(0, 200), status: 'NETWORK' } });
      }
      if (status >= 200 && status < 300) return text;
      last = toError(status, text);
      if (!last.retryable || attempt === MAX_ATTEMPTS) throw last;
      const wait = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.min(30_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
      await this.sleep(wait);
    }
    throw last!;
  }

  private tokens(json: { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string }): GoogleTokens {
    if (!json.access_token) throw new PeopleApiError(502, 'NO_ACCESS_TOKEN', 'Google did not return an access token.');
    return { accessToken: json.access_token, expiresIn: json.expires_in ?? 3600, refreshToken: json.refresh_token, scope: json.scope ?? '' };
  }

  async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<GoogleTokens> {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: this.clientId, client_secret: this.clientSecret });
    return this.tokens(JSON.parse(await this.raw('POST', TOKEN_URL, FORM, body.toString())));
  }

  async refresh(refreshToken: string): Promise<GoogleTokens> {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: this.clientId, client_secret: this.clientSecret });
    return this.tokens(JSON.parse(await this.raw('POST', TOKEN_URL, FORM, body.toString())));
  }

  async account(accessToken: string): Promise<GoogleAccount> {
    const j = JSON.parse(await this.raw('GET', USERINFO_URL, { Authorization: `Bearer ${accessToken}` })) as { sub?: string; email?: string; email_verified?: boolean; hd?: string };
    if (!j.sub || !j.email) throw new PeopleApiError(502, 'NO_ACCOUNT', 'Google did not say which account was connected.');
    return { sub: j.sub, email: j.email.toLowerCase(), emailVerified: j.email_verified === true, hd: j.hd };
  }

  async revoke(token: string): Promise<void> {
    try { await this.raw('POST', REVOKE_URL, FORM, new URLSearchParams({ token }).toString()); } catch (e) {
      // Already revoked or expired: nothing left to revoke.
      if (!(e instanceof PeopleApiError) || e.status !== 400) throw e;
    }
  }

  async listContacts(accessToken: string, pageToken?: string): Promise<PeoplePage> {
    const params = new URLSearchParams({ personFields: 'names,phoneNumbers,clientData', pageSize: '1000', sortOrder: 'LAST_MODIFIED_ASCENDING' });
    if (pageToken) params.set('pageToken', pageToken);
    const j = JSON.parse(await this.raw('GET', `${PEOPLE}/people/me/connections?${params}`, { Authorization: `Bearer ${accessToken}` })) as {
      connections?: Partial<GooglePerson>[]; nextPageToken?: string; totalPeople?: number;
    };
    return {
      people: (j.connections ?? []).map((p) => ({
        resourceName: p.resourceName ?? '', etag: p.etag ?? '', names: p.names ?? [], phoneNumbers: p.phoneNumbers ?? [], clientData: p.clientData ?? [],
      })),
      nextPageToken: j.nextPageToken, totalPeople: j.totalPeople,
    };
  }
}

export { CONTACTS_SCOPE };
