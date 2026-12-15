/**
 * Google Contacts sync: what the integration needs from Google — OAuth (code exchange, refresh, revoke), the signed-in
 * account, and the People API contact list. The real client is PeopleRestClient; tests use testing/fake-people.ts.
 */

export interface GoogleTokens {
  accessToken: string;
  /** Seconds. */
  expiresIn: number;
  /** Only on the first consent (prompt=consent asks for it every time). */
  refreshToken?: string;
  /** Space-separated scopes actually granted. */
  scope: string;
}

export interface GoogleAccount { sub: string; email: string; emailVerified: boolean; hd?: string }

export interface GooglePerson {
  resourceName: string;
  etag: string;
  names: { displayName?: string; givenName?: string; familyName?: string }[];
  phoneNumbers: { value?: string; canonicalForm?: string }[];
  /** Private key/value pairs only this application sees (the LMS key of a contact it manages). */
  clientData: { key: string; value: string }[];
}

export interface PeoplePage { people: GooglePerson[]; nextPageToken?: string; totalPeople?: number }

/** A Google refusal in plain words; `reconnect` = the stored authorisation is no longer valid. */
export class PeopleApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly reconnect = false) { super(message); }
}

export interface PeopleApi {
  exchangeCode(code: string, verifier: string, redirectUri: string): Promise<GoogleTokens>;
  refresh(refreshToken: string): Promise<GoogleTokens>;
  account(accessToken: string): Promise<GoogleAccount>;
  revoke(token: string): Promise<void>;
  /** One page of the account's contacts (names, phone numbers, this application's client data). */
  listContacts(accessToken: string, pageToken?: string): Promise<PeoplePage>;
}
