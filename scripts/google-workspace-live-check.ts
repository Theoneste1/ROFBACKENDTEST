/**
 * Live check of the Google APIs the integration relies on, against a TEST Shared Drive with DUMMY data only.
 * The automated tests use an in-memory fake; this script is what proves the real Google behaviour.
 *
 *   GOOGLE_SERVICE_ACCOUNT_KEY_BASE64=…  GOOGLE_TEST_SHARED_DRIVE_ID=…  [GOOGLE_TEST_COLLABORATOR_EMAIL=…]  npx tsx scripts/google-workspace-live-check.ts
 *
 * It creates one folder "LMS live check <timestamp>" in the test Shared Drive and works only inside it:
 *   1. the service account opens the Shared Drive;
 *   2. folder creation and lookup by name (no duplicate on a second lookup);
 *   3. a native spreadsheet inside the Shared Drive, found again by its appProperties;
 *   4. RAW writes keep "=…" text as text; USER_ENTERED HYPERLINK becomes a formula;
 *   5. ROW developer metadata FOLLOWS ITS ROW after sortRange, and a write by metadata lands on the moved row;
 *   6. protected ranges are created with the service account as editor;
 *   7. a PDF upload (resumable) and its webViewLink;
 *   8. restricted sharing with GOOGLE_TEST_COLLABORATOR_EMAIL (if given) and its removal;
 *   9. the Drive change list reports the spreadsheet.
 * Nothing is deleted: remove the "LMS live check" folder by hand afterwards. Exit code 1 on the first failed check.
 */
import 'dotenv/config';

import { parseServiceAccountKey } from '../src/google-workspace/google-config.js';
import { GoogleRestClient } from '../src/google-workspace/google-rest.client.js';
import { ROW_KEY } from '../src/google-workspace/google-api.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function main() {
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64;
  const driveId = process.env.GOOGLE_TEST_SHARED_DRIVE_ID;
  if (!key || !driveId) throw new Error('Set GOOGLE_SERVICE_ACCOUNT_KEY_BASE64 and GOOGLE_TEST_SHARED_DRIVE_ID (a TEST Shared Drive).');
  const g = new GoogleRestClient(parseServiceAccountKey(key));
  const results: Array<[string, boolean, string]> = [];
  const check = (name: string, ok: boolean, detail = '') => {
    results.push([name, ok, detail]);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
    if (!ok) throw new Error(`Live check failed: ${name}`);
  };

  const drive = await g.getSharedDrive(driveId);
  check('1. service account opens the Shared Drive', !!drive.id, drive.name);

  const name = `LMS live check ${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const folder = await g.createFolder(driveId, driveId, name);
  const again = await g.findFolder(driveId, driveId, name);
  check('2. folder created and found again by name', again?.id === folder.id, folder.id);

  const marker = `live-${Date.now()}`;
  const file = await g.createSpreadsheetFile(driveId, folder.id, 'Live check sheet', { rofSheetId: marker });
  const found = await g.findFileByAppProperty(driveId, 'rofSheetId', marker);
  check('3. spreadsheet in the Shared Drive, found by appProperties', found?.id === file.id, file.webViewLink ?? '');

  const tab = (await g.getTabs(file.id))[0];
  await g.batchUpdate(file.id, [{ updateSheetProperties: { properties: { sheetId: tab.sheetId, title: 'Students' }, fields: 'title' } }]);
  await g.updateValues(file.id, "'Students'!A1", [['Row ID', 'Name', 'Mark', 'Link'], ['row-b', '=1+1', 2, null], ['row-a', 'Alice', 9, null]], 'RAW');
  await g.updateValues(file.id, "'Students'!D2", [['=HYPERLINK("https://example.org","Open paper")'], ['']], 'USER_ENTERED');
  const v1 = await g.getValues(file.id, "'Students'!A1:D3");
  check('4a. RAW text that looks like a formula stays text', v1[1][1] === '=1+1' || v1[1][1] === "'=1+1", JSON.stringify(v1[1][1]));
  check('4b. USER_ENTERED HYPERLINK is a formula', String(v1[1][3]).startsWith('=HYPERLINK('), String(v1[1][3]));

  await g.batchUpdate(file.id, [1, 2].map((i) => ({
    createDeveloperMetadata: { developerMetadata: { metadataKey: ROW_KEY, metadataValue: i === 1 ? 'row-b' : 'row-a', visibility: 'DOCUMENT', location: { dimensionRange: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: i, endIndex: i + 1 } } } },
  })));
  // Sort data rows by Row ID: row-a moves up, row-b down.
  await g.batchUpdate(file.id, [{ sortRange: { range: { sheetId: tab.sheetId, startRowIndex: 1, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 4 }, sortSpecs: [{ dimensionIndex: 0, sortOrder: 'ASCENDING' }] } }]);
  const { missing } = await g.updateRowsByKey(file.id, [{ key: 'row-b', values: [null, null, 5] }], 'RAW');
  const v2 = await g.getValues(file.id, "'Students'!A1:C3");
  const rowB = v2.find((r) => r[0] === 'row-b');
  const rowA = v2.find((r) => r[0] === 'row-a');
  check('5. metadata follows the sorted row; a write by key lands on it', missing.length === 0 && rowB?.[2] === 5 && rowA?.[2] === 9 && v2[1][0] === 'row-a', JSON.stringify(v2));

  const replies = await g.batchUpdate(file.id, [{ addProtectedRange: { protectedRange: { range: { sheetId: tab.sheetId, startRowIndex: 0, endRowIndex: 1 }, description: 'live check', warningOnly: false, editors: { users: [g.serviceAccountEmail()] } } } }]);
  check('6. protected range created', typeof replies[0]?.addProtectedRange?.protectedRange?.protectedRangeId === 'number');

  const pdf = await g.uploadFile(driveId, folder.id, 'LIVE-CHECK v1.pdf', 'application/pdf', PDF, { rofPaperCopy: marker });
  check('7. PDF uploaded (resumable) with a view link', !!pdf.webViewLink, pdf.webViewLink ?? '');

  const collaborator = process.env.GOOGLE_TEST_COLLABORATOR_EMAIL;
  if (collaborator) {
    const pid = await g.addPermission(file.id, collaborator, 'commenter', false);
    await g.removePermission(file.id, pid);
    check('8. restricted sharing with one account, then removed', !!pid, collaborator);
  } else {
    console.log('SKIP  8. sharing (set GOOGLE_TEST_COLLABORATOR_EMAIL to a test Google account)');
  }

  // 9a. An invalid page token is recognised as such (the synchronisation restarts only on this, never on 401 / 403).
  const bad = await g.listChanges(driveId, 'invalid-page-token-for-live-check').then(() => null, (e) => e);
  check('9a. an invalid change-list page token is classified as invalidPageToken', !!bad && bad.invalidPageToken === true,
    bad ? `status ${bad.status}, reason ${bad.reason}, location ${bad.location}` : 'no error returned');

  const token = await g.getStartPageToken(driveId);
  await g.updateValues(file.id, "'Students'!B3", [['Alice B']], 'RAW');
  let seen = false;
  for (let i = 0; i < 6 && !seen; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const ch = await g.listChanges(driveId, token);
    seen = ch.changes.some((c) => c.fileId === file.id);
  }
  check('9. the Drive change list reports the edited spreadsheet', seen, 'within 30 s');

  console.log(`\nAll live checks passed (${results.length}). Remove the folder "${name}" from the test Shared Drive when done.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
