/**
 * ROF LMS — optional "this spreadsheet changed" notice (Google Workspace integration, stage 3).
 *
 * WHAT IT DOES: when a collaborator edits a connected spreadsheet, it tells the LMS to read that spreadsheet NOW
 * (instead of within about a minute through the Drive change list). It sends NO cell values: the LMS reads the
 * spreadsheet itself and checks every change. If this script is not installed, nothing breaks.
 *
 * WHERE: a standalone Apps Script project owned by a ROF Workspace account (e.g. lms-sync@rwandaolympiadfoundation.org)
 * that can open the spreadsheets. Google allows 20 triggers per user per script: past 10 spreadsheets (two triggers
 * each), the remaining ones rely on the Drive change list (about 1 minute) and the 30-minute reconciliation.
 *
 * SETUP (Project Settings -> Script properties; never put these values in this source file):
 *   LMS_NOTICE_URL      https://<api-host>/api/v1/integrations/google-sheets/notice
 *   LMS_NOTICE_SECRET   the same value as GOOGLE_SHEETS_NOTIFY_SECRET on the backend (32+ characters)
 *   SPREADSHEET_IDS     comma-separated spreadsheet ids (from the LMS Google Workspace page)
 * Then run installTriggers() once and accept the permissions (spreadsheets, external requests, triggers).
 */

function installTriggers() {
  var props = PropertiesService.getScriptProperties();
  var ids = String(props.getProperty('SPREADSHEET_IDS') || '').split(',').map(function (s) { return s.trim(); }).filter(String);
  var existing = ScriptApp.getProjectTriggers().map(function (t) { return t.getTriggerSourceId(); });
  ids.forEach(function (id) {
    if (existing.indexOf(id) >= 0) return;                // already installed
    ScriptApp.newTrigger('onSheetChange').forSpreadsheet(id).onChange().create();
    ScriptApp.newTrigger('onSheetChange').forSpreadsheet(id).onEdit().create();
  });
}

function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

function onSheetChange(e) {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('LMS_NOTICE_URL');
  var secret = props.getProperty('LMS_NOTICE_SECRET');
  if (!url || !secret || !e || !e.source) return;
  // Google gives the editor's address only for accounts it can disclose (usually the same Workspace domain).
  var editor = '';
  try { editor = (e.user && e.user.getEmail && e.user.getEmail()) || ''; } catch (err) { editor = ''; }
  var notice = {
    spreadsheetId: e.source.getId(),
    timestamp: String(Math.floor(Date.now() / 1000)),
    nonce: Utilities.getUuid(),
    editor: editor,
  };
  var raw = Utilities.computeHmacSha256Signature(
    notice.timestamp + '.' + notice.spreadsheetId + '.' + notice.nonce + '.' + notice.editor, secret);
  notice.signature = raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(notice), muteHttpExceptions: true });
}
