/**
 * The three-way rule of the synchronisation (stage 3), pure: for one cell, compare
 *   base  — what the LMS last wrote to (or accepted from) the spreadsheet,
 *   sheet — what the spreadsheet holds now,
 *   lms   — what the LMS database holds now.
 *
 *   sheet = base, lms = base   → nothing to do
 *   sheet = base, lms ≠ base   → the LMS changed: write it to the sheet
 *   sheet ≠ base, sheet = lms  → both say the same: accept (new baseline)
 *   sheet ≠ base, lms = base   → a spreadsheet edit: decide by its column group (apply / propose / refuse)
 *   sheet ≠ base, lms ≠ base, sheet ≠ lms → CONFLICT: the LMS value is kept, never silently overwritten
 *
 * Row numbers play no part: rows are matched by the hidden row id (the submission id).
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type CellDecision =
  | { kind: 'NONE' }
  | { kind: 'LMS_TO_SHEET' }
  | { kind: 'SAME' }
  | { kind: 'SHEET_EDIT' }
  | { kind: 'CONFLICT' };

/** Texts compared as the user sees them: trimmed, inner runs of spaces folded (paste noise is not an edit). */
export const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

export function decide(base: string, sheet: string, lms: string): CellDecision {
  const b = norm(base), s = norm(sheet), d = norm(lms);
  if (s === b) return d === b ? { kind: 'NONE' } : { kind: 'LMS_TO_SHEET' };
  if (s === d) return { kind: 'SAME' };
  if (d === b) return { kind: 'SHEET_EDIT' };
  return { kind: 'CONFLICT' };
}

/** The same edit seen again (a repeated notice, a retry, a crash) has the same key. */
export function idempotencyKey(sheetId: string, rowKey: string, column: string, base: string, value: string): string {
  return createHash('sha256').update([sheetId, rowKey, column, norm(base), norm(value)].join('\u0000')).digest('hex');
}

/** HMAC of an Apps Script change notice: hex HMAC-SHA256 over "timestamp.spreadsheetId.nonce.editor". */
export function noticeSignature(secret: string, n: { timestamp: string; spreadsheetId: string; nonce: string; editor?: string | null }): string {
  return createHmac('sha256', secret).update(`${n.timestamp}.${n.spreadsheetId}.${n.nonce}.${n.editor ?? ''}`).digest('hex');
}

/** Constant-time comparison of two hex signatures. */
export function signatureMatches(expected: string, given: string): boolean {
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(/^[0-9a-f]+$/i.test(given) ? given : '', 'hex');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}
