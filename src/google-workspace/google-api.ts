/**
 * The small part of Google Drive v3 and Sheets v4 that the integration uses, behind one interface so the real REST
 * client (google-rest.client.ts) and the in-memory fake used by the automated tests (testing/fake-google.ts) are
 * interchangeable. Everything works inside ONE Shared Drive (supportsAllDrives on every Drive call).
 *
 * Errors: implementations throw GoogleApiError (status, Google's reason, a sanitised message). Retryable statuses
 * (429, 5xx) are retried with exponential backoff by the REST client before they reach the caller.
 */

export const GOOGLE_API = Symbol('GOOGLE_API');

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const SPREADSHEET_MIME = 'application/vnd.google-apps.spreadsheet';

export type DriveRole = 'reader' | 'commenter' | 'writer';
export type CellValue = string | number | boolean;

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
}

export interface DriveChange {
  fileId: string;
  removed: boolean;
  mimeType?: string;
}

export interface SpreadsheetTab {
  sheetId: number;
  title: string;
}

/** One write of a whole row found by its developer metadata (the row's submission id); null cells are skipped. */
export interface RowWrite {
  key: string;
  values: Array<CellValue | null>;
}

export class GoogleApiError extends Error {
  /** `location` is Google's errors[0].location (e.g. the parameter that was refused), when it says. */
  constructor(readonly status: number, readonly reason: string, message: string, readonly location: string | null = null) {
    super(message);
    this.name = 'GoogleApiError';
  }

  /**
   * Google refused the page token itself (invalid or expired): 400 or 410 naming the pageToken parameter, the
   * invalidPageToken reason, or a message about the page token. Never true for authentication, permission, quota or
   * not-found errors (401, 403, 404), which must surface instead of being treated as a stale position.
   */
  get invalidPageToken(): boolean {
    if (this.status !== 400 && this.status !== 410) return false;
    return this.location === 'pageToken' || this.reason === 'invalidPageToken' || /page ?token/i.test(this.message);
  }

  get retryable(): boolean {
    return this.status === 429 || this.status >= 500 || this.status === 0;
  }
}

/** The developer metadata key on every data row (ROW location): its value is the row's TestSubmission id. */
export const ROW_KEY = 'rofSubmissionId';

export interface GoogleApi {
  /** The service account's e-mail (who the integration acts as). */
  serviceAccountEmail(): string;

  // ── Drive ──────────────────────────────────────────────────────────────────────────────────────────────────────
  getSharedDrive(driveId: string): Promise<{ id: string; name: string }>;
  /** A non-trashed folder with this exact name directly inside the parent, or null. */
  findFolder(driveId: string, parentId: string, name: string): Promise<DriveFile | null>;
  createFolder(driveId: string, parentId: string, name: string): Promise<DriveFile>;
  /** A non-trashed file of this Shared Drive whose appProperties has key = value, or null. */
  findFileByAppProperty(driveId: string, key: string, value: string): Promise<DriveFile | null>;
  /** One file by id, or null when it no longer exists or is trashed. */
  getFile(fileId: string): Promise<DriveFile | null>;
  uploadFile(driveId: string, parentId: string, name: string, mimeType: string, data: Buffer, appProperties: Record<string, string>): Promise<DriveFile>;
  /** A new native Google Sheets file in the folder (created through Drive so it lives in the Shared Drive). */
  createSpreadsheetFile(driveId: string, parentId: string, name: string, appProperties: Record<string, string>): Promise<DriveFile>;
  /** Restricted sharing with one Google account (never "anyone"); returns the permission id. */
  addPermission(fileId: string, email: string, role: DriveRole, notify: boolean, message?: string): Promise<string>;
  removePermission(fileId: string, permissionId: string): Promise<void>;
  getStartPageToken(driveId: string): Promise<string>;
  listChanges(driveId: string, pageToken: string): Promise<{ changes: DriveChange[]; nextPageToken?: string; newStartPageToken?: string }>;

  // ── Sheets ─────────────────────────────────────────────────────────────────────────────────────────────────────
  getTabs(spreadsheetId: string): Promise<SpreadsheetTab[]>;
  /** spreadsheets.batchUpdate; returns the replies in request order. */
  batchUpdate(spreadsheetId: string, requests: object[]): Promise<Array<Record<string, any>>>;
  /** Values of an A1 range, formulas as written (valueRenderOption FORMULA); trailing empty cells omitted. */
  getValues(spreadsheetId: string, range: string): Promise<CellValue[][]>;
  /** values.update with RAW (text is never parsed as a formula) or USER_ENTERED (only for formulas the LMS builds). */
  updateValues(spreadsheetId: string, range: string, values: Array<Array<CellValue | null>>, input: 'RAW' | 'USER_ENTERED'): Promise<void>;
  /** values.batchUpdateByDataFilter: each row is found by its ROW_KEY metadata wherever it has been sorted to. Returns the keys not found. */
  updateRowsByKey(spreadsheetId: string, rows: RowWrite[], input: 'RAW' | 'USER_ENTERED'): Promise<{ missing: string[] }>;
}
