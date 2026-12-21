/**
 * In-memory Google OAuth + People API for the automated tests (never used by the running server unless a test installs
 * it). It models what the integration relies on: authorization codes bound to a PKCE verifier, refresh tokens that can
 * be revoked (invalid_grant afterwards), the signed-in account, granted scopes, and a paged contact list with names,
 * phone numbers (canonicalForm only when Google could parse the number) and client data. Failures can be injected.
 * Mocked behaviour is not proof of Google's behaviour.
 */
import { createHash, randomUUID } from 'crypto';

import { CONTACTS_SCOPE } from '../google-contacts.config.js';
import { PeopleApiError, type GoogleAccount, type GooglePerson, type GoogleTokens, type NewPerson, type PeopleApi, type PeoplePage } from '../people-api.js';

const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');

export class FakePeople implements PeopleApi {
  /** The account the next consent signs in with, and what it grants. */
  account_: GoogleAccount = { sub: 'google-sub-1', email: 'owner@rof.test', emailVerified: true, hd: 'rof.test' };
  grantedScopes = `openid email ${CONTACTS_SCOPE}`;
  giveRefreshToken = true;
  pageSize = 2;
  /** Fail the next calls of a method (e.g. { listContacts: 1 }). */
  failures: Partial<Record<keyof PeopleApi, number>> = {};
  calls: string[] = [];
  readonly contacts: GooglePerson[] = [];
  private codes = new Map<string, { challenge: string; redirectUri: string }>();
  private refreshTokens = new Set<string>();
  private accessTokens = new Set<string>();

  /** What Google's consent page does after the user accepts: a code for this PKCE challenge. */
  consent(challenge: string, redirectUri: string): string {
    const code = `code-${randomUUID()}`;
    this.codes.set(code, { challenge, redirectUri });
    return code;
  }

  private seq = 0;
  private version = 0;

  addContact(name: string | null, phones: { value: string; canonicalForm?: string }[], clientData: { key: string; value: string }[] = []): GooglePerson {
    const n = ++this.seq;
    const p: GooglePerson = {
      resourceName: `people/c${n}`, etag: `etag-${n}-${++this.version}`,
      names: name === null ? [] : [{ displayName: name, givenName: name }], phoneNumbers: phones, clientData,
    };
    this.contacts.push(p);
    return p;
  }

  /** The owner edits a contact in Google (a new etag). */
  edit(resourceName: string, name: string) {
    const c = this.find(resourceName)!;
    c.names = [{ displayName: name, givenName: name }];
    c.etag = `etag-edit-${++this.version}`;
  }

  find(resourceName: string) { return this.contacts.find((c) => c.resourceName === resourceName); }
  byName(name: string) { return this.contacts.filter((c) => c.names[0]?.displayName === name); }

  private fail(m: keyof PeopleApi) {
    this.calls.push(m);
    if (this.failures[m]) { this.failures[m]!--; throw new PeopleApiError(503, 'UNAVAILABLE', 'Google: the service is unavailable (injected).'); }
  }

  private issue(withRefresh: boolean): GoogleTokens {
    const accessToken = `at-${randomUUID()}`;
    this.accessTokens.add(accessToken);
    const refreshToken = withRefresh ? `rt-${randomUUID()}` : undefined;
    if (refreshToken) this.refreshTokens.add(refreshToken);
    return { accessToken, expiresIn: 3600, refreshToken, scope: this.grantedScopes };
  }

  private checkAccess(token: string) {
    if (!this.accessTokens.has(token)) throw new PeopleApiError(401, 'UNAUTHENTICATED', 'Google: invalid credentials.', true);
  }

  async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<GoogleTokens> {
    this.fail('exchangeCode');
    const c = this.codes.get(code);
    this.codes.delete(code);
    if (!c || c.challenge !== s256(verifier) || c.redirectUri !== redirectUri) throw new PeopleApiError(400, 'invalid_grant', 'Google: Bad Request', true);
    return this.issue(this.giveRefreshToken);
  }

  async refresh(refreshToken: string): Promise<GoogleTokens> {
    this.fail('refresh');
    if (!this.refreshTokens.has(refreshToken)) throw new PeopleApiError(400, 'invalid_grant', 'Google: Token has been expired or revoked.', true);
    return this.issue(false);
  }

  async account(accessToken: string): Promise<GoogleAccount> {
    this.fail('account');
    this.checkAccess(accessToken);
    return { ...this.account_ };
  }

  async revoke(token: string): Promise<void> {
    this.fail('revoke');
    this.refreshTokens.delete(token);
    this.accessTokens.delete(token);
  }

  /** Revoke every authorisation (as the account owner does in their Google account settings). */
  revokeAll() { this.refreshTokens.clear(); this.accessTokens.clear(); }

  async listContacts(accessToken: string, pageToken?: string): Promise<PeoplePage> {
    this.fail('listContacts');
    this.checkAccess(accessToken);
    const start = pageToken ? Number(pageToken) : 0;
    const people = this.contacts.slice(start, start + this.pageSize).map((p) => structuredClone(p));
    const next = start + this.pageSize < this.contacts.length ? String(start + this.pageSize) : undefined;
    return { people, nextPageToken: next, totalPeople: this.contacts.length };
  }

  async getContact(accessToken: string, resourceName: string): Promise<GooglePerson | null> {
    this.fail('getContact');
    this.checkAccess(accessToken);
    const c = this.find(resourceName);
    return c ? structuredClone(c) : null;
  }

  async createContacts(accessToken: string, people: NewPerson[]): Promise<GooglePerson[]> {
    this.fail('createContacts');
    this.checkAccess(accessToken);
    if (people.length > 200) throw new PeopleApiError(400, 'TOO_MANY', 'At most 200 contacts per request.');
    return people.map((p) => structuredClone(this.addContact(p.name, [{ value: p.phone, canonicalForm: p.phone }], p.clientData)));
  }

  async updateContact(accessToken: string, resourceName: string, etag: string, change: { names: GooglePerson['names']; clientData: GooglePerson['clientData'] }): Promise<GooglePerson> {
    this.fail('updateContact');
    this.checkAccess(accessToken);
    const c = this.find(resourceName);
    if (!c) throw new PeopleApiError(404, 'NOT_FOUND', 'Google: Requested entity was not found.');
    if (c.etag !== etag) throw new PeopleApiError(400, 'FAILED_PRECONDITION', 'Google: Request person.etag is different than the current person.etag.');
    // Google computes the display name from the parts written.
    c.names = change.names.map((n) => {
      const { displayName: _d, ...w } = n;
      return { ...w, displayName: [w.honorificPrefix, w.givenName, w.middleName, w.familyName, w.honorificSuffix].filter(Boolean).join(' ') || w.unstructuredName || '' };
    });
    c.clientData = change.clientData;
    c.etag = `etag-upd-${++this.version}`;
    return structuredClone(c);
  }

  async deleteContact(accessToken: string, resourceName: string): Promise<void> {
    this.fail('deleteContact');
    this.checkAccess(accessToken);
    const i = this.contacts.findIndex((c) => c.resourceName === resourceName);
    if (i < 0) throw new PeopleApiError(404, 'NOT_FOUND', 'Google: Requested entity was not found.');
    this.contacts.splice(i, 1);
  }
}
