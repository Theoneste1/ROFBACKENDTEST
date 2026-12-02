/**
 * In-memory Google Drive + Sheets for the automated tests (never used by the running server unless a test module
 * provides it). It models what the integration relies on:
 *   - a Shared Drive with folders, files, appProperties and per-file permissions;
 *   - the Drive change list (every change to a file advances the page token);
 *   - spreadsheets with tabs, a value grid, ROW developer metadata that MOVES WITH ITS ROW when collaborators sort,
 *     protected ranges, and the RAW / USER_ENTERED / null-skips rules of values writes;
 *   - collaborator actions (edit cells, paste blocks, sort, move, delete and append rows) and injected failures.
 * Mocked behaviour is not proof of Google's behaviour: the live checks in scripts/google-workspace-live-check.ts are.
 */
import { randomUUID } from 'node:crypto';

import {
  FOLDER_MIME, GoogleApiError, ROW_KEY, SPREADSHEET_MIME,
  type CellValue, type DriveChange, type DriveFile, type DriveRole, type GoogleApi, type RowWrite, type SpreadsheetTab,
} from '../google-api.js';

interface FakeFile extends DriveFile { driveId: string; trashed: boolean; data?: Buffer; permissions: Array<{ id: string; email: string; role: DriveRole }> }
interface FakeTab { sheetId: number; title: string; grid: CellValue[][]; rowKeys: Array<string | null>; hiddenColumns: Set<number>; frozenRows: number }
interface FakeSheet { tabs: FakeTab[]; protectedRanges: Map<number, { range: any; editors: string[]; description?: string }> }

export class FakeGoogle implements GoogleApi {
  readonly drives = new Map<string, { id: string; name: string }>();
  readonly files = new Map<string, FakeFile>();
  readonly sheets = new Map<string, FakeSheet>();
  readonly calls: string[] = [];
  private changeLog: Array<{ token: number; fileId: string }> = [];
  private counter = 1;
  private nextProtectedId = 1000;
  private failures: Array<{ method: string; status: number; times: number; reason?: string; location?: string }> = [];

  constructor(private readonly email = 'rof-lms-sync@rof-test.iam.gserviceaccount.com') {}

  // ── Test controls ──────────────────────────────────────────────────────────────────────────────────────────────

  addSharedDrive(id: string, name: string) {
    this.drives.set(id, { id, name });
    this.files.set(id, { id, name, mimeType: FOLDER_MIME, driveId: id, trashed: false, permissions: [], parents: [] });
  }

  /** The next `times` calls of `method` (or '*' for any) fail with `status`. */
  failNext(method: string, status: number, times = 1, reason?: string, location?: string) {
    this.failures.push({ method, status, times, reason, location });
  }

  private maybeFail(method: string) {
    this.calls.push(method);
    const f = this.failures.find((x) => x.times > 0 && (x.method === method || x.method === '*'));
    if (!f) return;
    f.times--;
    throw new GoogleApiError(f.status, f.reason ?? (f.status === 429 ? 'rateLimitExceeded' : 'backendError'), `Injected ${f.status} on ${method}.`, f.location ?? null);
  }

  private touch(fileId: string) {
    this.changeLog.push({ token: ++this.counter, fileId });
  }

  tab(spreadsheetId: string, title = 'Students'): FakeTab {
    const s = this.sheets.get(spreadsheetId);
    const t = s?.tabs.find((x) => x.title === title) ?? s?.tabs[0];
    if (!t) throw new Error(`No spreadsheet ${spreadsheetId}`);
    return t;
  }

  /** The grid as a collaborator sees it (formulas shown as written). */
  grid(spreadsheetId: string): CellValue[][] {
    return this.tab(spreadsheetId).grid.map((r) => [...r]);
  }

  /** A collaborator edits one cell (row/col are 0-based grid indexes, row 0 = header). */
  userEdit(spreadsheetId: string, row: number, col: number, value: CellValue) {
    const t = this.tab(spreadsheetId);
    while (t.grid.length <= row) { t.grid.push([]); t.rowKeys.push(null); }
    t.grid[row][col] = value;
    this.touch(spreadsheetId);
  }

  /** A collaborator pastes a block of values starting at (row, col). */
  userPaste(spreadsheetId: string, row: number, col: number, block: CellValue[][]) {
    block.forEach((r, i) => r.forEach((v, j) => {
      const t = this.tab(spreadsheetId);
      while (t.grid.length <= row + i) { t.grid.push([]); t.rowKeys.push(null); }
      t.grid[row + i][col + j] = v;
    }));
    this.touch(spreadsheetId);
  }

  /** A collaborator sorts the data rows (below the header) by a column; metadata moves with each row. */
  userSort(spreadsheetId: string, col: number, descending = false) {
    const t = this.tab(spreadsheetId);
    const rows = t.grid.slice(1).map((r, i) => ({ r, k: t.rowKeys[i + 1] ?? null }));
    rows.sort((a, b) => String(a.r[col] ?? '').localeCompare(String(b.r[col] ?? ''), undefined, { numeric: true }) * (descending ? -1 : 1));
    t.grid = [t.grid[0], ...rows.map((x) => x.r)];
    t.rowKeys = [t.rowKeys[0] ?? null, ...rows.map((x) => x.k)];
    this.touch(spreadsheetId);
  }

  userDeleteRow(spreadsheetId: string, row: number) {
    const t = this.tab(spreadsheetId);
    t.grid.splice(row, 1); t.rowKeys.splice(row, 1);
    this.touch(spreadsheetId);
  }

  userAppendRow(spreadsheetId: string, values: CellValue[]) {
    const t = this.tab(spreadsheetId);
    t.grid.push([...values]); t.rowKeys.push(null);
    this.touch(spreadsheetId);
  }

  /** Grid row index (0-based) of the row whose metadata key is `key`. */
  rowOf(spreadsheetId: string, key: string): number {
    return this.tab(spreadsheetId).rowKeys.indexOf(key);
  }

  permissionsOf(fileId: string) {
    return [...(this.files.get(fileId)?.permissions ?? [])];
  }

  protectedRangesOf(spreadsheetId: string) {
    return [...(this.sheets.get(spreadsheetId)?.protectedRanges.values() ?? [])];
  }

  filesIn(parentId: string) {
    return [...this.files.values()].filter((f) => f.parents?.includes(parentId) && !f.trashed);
  }

  // ── GoogleApi ──────────────────────────────────────────────────────────────────────────────────────────────────

  serviceAccountEmail() { return this.email; }

  async getSharedDrive(driveId: string) {
    this.maybeFail('getSharedDrive');
    const d = this.drives.get(driveId);
    if (!d) throw new GoogleApiError(404, 'notFound', `Shared drive not found: ${driveId}.`);
    return d;
  }

  private view(f: FakeFile): DriveFile {
    return { id: f.id, name: f.name, mimeType: f.mimeType, webViewLink: f.webViewLink, parents: f.parents, appProperties: f.appProperties };
  }

  async findFolder(driveId: string, parentId: string, name: string) {
    this.maybeFail('findFolder');
    const f = [...this.files.values()].find((x) => x.driveId === driveId && !x.trashed && x.mimeType === FOLDER_MIME && x.name === name && x.parents?.includes(parentId));
    return f ? this.view(f) : null;
  }

  private create(driveId: string, parentId: string, name: string, mimeType: string, appProperties: Record<string, string> = {}, data?: Buffer): FakeFile {
    if (!this.files.has(parentId)) throw new GoogleApiError(404, 'notFound', `File not found: ${parentId}.`);
    const id = `f_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const kind = mimeType === FOLDER_MIME ? 'drive/folders' : mimeType === SPREADSHEET_MIME ? 'spreadsheets/d' : 'file/d';
    const f: FakeFile = { id, name, mimeType, driveId, trashed: false, parents: [parentId], appProperties, data, permissions: [], webViewLink: `https://docs.google.com/${kind}/${id}` };
    this.files.set(id, f);
    this.touch(id);
    return f;
  }

  async createFolder(driveId: string, parentId: string, name: string) {
    this.maybeFail('createFolder');
    return this.view(this.create(driveId, parentId, name, FOLDER_MIME));
  }

  async findFileByAppProperty(driveId: string, key: string, value: string) {
    this.maybeFail('findFileByAppProperty');
    const f = [...this.files.values()].find((x) => x.driveId === driveId && !x.trashed && x.appProperties?.[key] === value);
    return f ? this.view(f) : null;
  }

  async getFile(fileId: string) {
    this.maybeFail('getFile');
    const f = this.files.get(fileId);
    return f && !f.trashed ? this.view(f) : null;
  }

  /** A collaborator (or an administrator) deletes a Drive file. */
  trash(fileId: string) {
    const f = this.files.get(fileId);
    if (f) { f.trashed = true; this.touch(fileId); }
  }

  /** The bytes of an uploaded file. */
  dataOf(fileId: string): Buffer | undefined {
    return this.files.get(fileId)?.data;
  }

  async uploadFile(driveId: string, parentId: string, name: string, mimeType: string, data: Buffer, appProperties: Record<string, string>) {
    this.maybeFail('uploadFile');
    return this.view(this.create(driveId, parentId, name, mimeType, appProperties, Buffer.from(data)));
  }

  async createSpreadsheetFile(driveId: string, parentId: string, name: string, appProperties: Record<string, string>) {
    this.maybeFail('createSpreadsheetFile');
    const f = this.create(driveId, parentId, name, SPREADSHEET_MIME, appProperties);
    this.sheets.set(f.id, { tabs: [{ sheetId: 0, title: 'Sheet1', grid: [], rowKeys: [], hiddenColumns: new Set(), frozenRows: 0 }], protectedRanges: new Map() });
    return this.view(f);
  }

  async addPermission(fileId: string, email: string, role: DriveRole) {
    this.maybeFail('addPermission');
    const f = this.files.get(fileId);
    if (!f) throw new GoogleApiError(404, 'notFound', `File not found: ${fileId}.`);
    const existing = f.permissions.find((p) => p.email === email);
    if (existing) { existing.role = role; return existing.id; }
    const id = `p_${randomUUID().slice(0, 8)}`;
    f.permissions.push({ id, email, role });
    this.touch(fileId);
    return id;
  }

  async removePermission(fileId: string, permissionId: string) {
    this.maybeFail('removePermission');
    const f = this.files.get(fileId);
    if (f) f.permissions = f.permissions.filter((p) => p.id !== permissionId);
  }

  async getStartPageToken() {
    this.maybeFail('getStartPageToken');
    return String(this.counter);
  }

  async listChanges(_driveId: string, pageToken: string) {
    this.maybeFail('listChanges');
    const from = Number(pageToken);
    const ids = [...new Set(this.changeLog.filter((c) => c.token > from).map((c) => c.fileId))];
    const changes: DriveChange[] = ids.map((fileId) => ({ fileId, removed: false, mimeType: this.files.get(fileId)?.mimeType }));
    return { changes, newStartPageToken: String(this.counter) };
  }

  async getTabs(spreadsheetId: string): Promise<SpreadsheetTab[]> {
    this.maybeFail('getTabs');
    const s = this.sheets.get(spreadsheetId);
    if (!s) throw new GoogleApiError(404, 'notFound', `Spreadsheet not found: ${spreadsheetId}.`);
    return s.tabs.map((t) => ({ sheetId: t.sheetId, title: t.title }));
  }

  async batchUpdate(spreadsheetId: string, requests: object[]) {
    this.maybeFail('batchUpdate');
    const s = this.sheets.get(spreadsheetId);
    if (!s) throw new GoogleApiError(404, 'notFound', `Spreadsheet not found: ${spreadsheetId}.`);
    const tabById = (id: number) => s.tabs.find((t) => t.sheetId === id) ?? s.tabs[0];
    const replies: Array<Record<string, any>> = [];
    for (const req of requests as Array<Record<string, any>>) {
      if (req.updateSheetProperties) {
        const p = req.updateSheetProperties.properties;
        const t = tabById(p.sheetId);
        if (p.title) t.title = p.title;
        if (p.gridProperties?.frozenRowCount !== undefined) t.frozenRows = p.gridProperties.frozenRowCount;
        replies.push({});
      } else if (req.createDeveloperMetadata) {
        const m = req.createDeveloperMetadata.developerMetadata;
        const r = m.location.dimensionRange;
        const t = tabById(r.sheetId);
        for (let i = r.startIndex; i < r.endIndex; i++) {
          while (t.rowKeys.length <= i) { t.rowKeys.push(null); t.grid.push([]); }
          t.rowKeys[i] = m.metadataValue;
        }
        replies.push({ createDeveloperMetadata: { developerMetadata: { metadataId: this.nextProtectedId++ } } });
      } else if (req.addProtectedRange) {
        const id = this.nextProtectedId++;
        const p = req.addProtectedRange.protectedRange;
        s.protectedRanges.set(id, { range: p.range, editors: p.editors?.users ?? [], description: p.description });
        replies.push({ addProtectedRange: { protectedRange: { ...p, protectedRangeId: id } } });
      } else if (req.deleteProtectedRange) {
        s.protectedRanges.delete(req.deleteProtectedRange.protectedRangeId);
        replies.push({});
      } else if (req.updateDimensionProperties) {
        const r = req.updateDimensionProperties.range;
        const t = tabById(r.sheetId);
        if (r.dimension === 'COLUMNS' && req.updateDimensionProperties.properties?.hiddenByUser) for (let i = r.startIndex; i < r.endIndex; i++) t.hiddenColumns.add(i);
        replies.push({});
      } else {
        replies.push({});   // formatting, data validation, …: accepted, no effect on values
      }
    }
    this.touch(spreadsheetId);
    return replies;
  }

  async getValues(spreadsheetId: string, range = '') {
    this.maybeFail('getValues');
    const t = this.tab(spreadsheetId);
    // A1 range: rows and columns as Google returns them (e.g. A1:Z, A5:Z5, A1:A).
    const m = /!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(range);
    const c0 = m ? colIndex(m[1]) : 0, r0 = m && m[2] ? Number(m[2]) - 1 : 0;
    const c1 = m && m[3] ? colIndex(m[3]) : Number.MAX_SAFE_INTEGER, r1 = m && m[4] ? Number(m[4]) - 1 : Number.MAX_SAFE_INTEGER;
    const rows = t.grid.slice(r0, r1 + 1).map((full) => {
      const r = full.slice(c0, c1 + 1);
      const out = r.map((v) => (v === undefined || v === null ? '' : v));
      while (out.length && out[out.length - 1] === '') out.pop();
      return out;
    });
    while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
    return rows;
  }

  private writeRow(t: FakeTab, row: number, start: number, values: Array<CellValue | null>) {
    while (t.grid.length <= row) { t.grid.push([]); t.rowKeys.push(null); }
    values.forEach((v, j) => { if (v !== null) t.grid[row][start + j] = v; });
  }

  async updateValues(spreadsheetId: string, range: string, values: Array<Array<CellValue | null>>, _input: 'RAW' | 'USER_ENTERED' = 'RAW') {
    this.maybeFail('updateValues');
    const t = this.tab(spreadsheetId);
    const m = /!([A-Z]+)(\d+)/.exec(range);
    const col = m ? colIndex(m[1]) : 0;
    const row = m ? Number(m[2]) - 1 : 0;
    values.forEach((r, i) => this.writeRow(t, row + i, col, r));
    this.touch(spreadsheetId);
  }

  async updateRowsByKey(spreadsheetId: string, rows: RowWrite[], _input: 'RAW' | 'USER_ENTERED' = 'RAW') {
    this.maybeFail('updateRowsByKey');
    const t = this.tab(spreadsheetId);
    const missing: string[] = [];
    for (const r of rows) {
      const i = t.rowKeys.indexOf(r.key);
      if (i < 0) { missing.push(r.key); continue; }
      this.writeRow(t, i, 0, r.values);
    }
    this.touch(spreadsheetId);
    return { missing };
  }
}

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export { ROW_KEY };
