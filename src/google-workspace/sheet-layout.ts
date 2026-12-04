/**
 * The spreadsheet's columns and the text rules shared by the writer (LMS → sheet) and the synchronisation
 * (sheet → LMS), so both always agree on what a cell means. Pure: no database, no Google.
 *
 * Columns (owner instruction, stage 1): a hidden row id (TestSubmission.id — the stable row identifier, never the row
 * number), the Student ID (User.id), the student's identity, programme / examination / round, one column per question
 * from TestQuestion (never a fixed number), the official total (backend, marks-report.ts rules), the paper link, the
 * six-stage camp selection, remarks, last updated, and the sync status.
 *
 * Column groups decide who may edit what (backend-checked on every change; protected ranges in the sheet as well):
 *   KEY, PROTECTED   never accepted from the sheet (reverted);
 *   IDENTITY         proposals for an Administrator (stage 5);
 *   MARKS            proposals for a Head Coach or Administrator (stage 4, MarkChangeRequest);
 *   CAMP, REMARKS    applied directly when allowed (stage 3).
 */

import type { CellValue } from './google-api.js';

export const TAB_TITLE = 'Students';
export const COLUMN_GROUPS = ['IDENTITY', 'MARKS', 'CAMP', 'REMARKS'] as const;
export type EditableGroup = (typeof COLUMN_GROUPS)[number];
export type ColumnGroup = 'KEY' | 'PROTECTED' | EditableGroup;
export const DEFAULT_EDITABLE_GROUPS: Record<EditableGroup, boolean> = { IDENTITY: true, MARKS: true, CAMP: true, REMARKS: true };

export interface SheetColumn {
  key: string;
  header: string;
  group: ColumnGroup;
  /** Mark columns only. */
  questionId?: string;
  order?: number;
  maxMarks?: number;
}

export const DASH = '—';

export const CAMP_STATUSES = ['NOT_ASSESSED', 'SUSPECTED_CANDIDATE', 'RECOMMENDED', 'SELECTED', 'CONFIRMED', 'NOT_SELECTED'] as const;
export type CampStatus = (typeof CAMP_STATUSES)[number];
export const CAMP_LABEL: Record<CampStatus, string> = {
  NOT_ASSESSED: 'Not assessed', SUSPECTED_CANDIDATE: 'Suspected candidate', RECOMMENDED: 'Recommended for camp',
  SELECTED: 'Selected for camp', CONFIRMED: 'Confirmed attendance', NOT_SELECTED: 'Not selected',
};
export const GENDER_LABEL = { FEMALE: 'Female', MALE: 'Male' } as const;
export const GRADES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;

export interface LayoutQuestion { id: string; order: number; maxMarks: number }

export function buildLayout(questions: LayoutQuestion[]): SheetColumn[] {
  const qs = [...questions].sort((a, b) => a.order - b.order);
  return [
    { key: 'rowId', header: 'Row ID (do not edit)', group: 'KEY' },
    { key: 'studentId', header: 'Student ID', group: 'PROTECTED' },
    { key: 'studentName', header: 'Student name', group: 'IDENTITY' },
    { key: 'schoolCode', header: 'School code', group: 'IDENTITY' },
    { key: 'schoolName', header: 'School name', group: 'IDENTITY' },
    { key: 'level', header: 'Level', group: 'IDENTITY' },
    { key: 'gender', header: 'Gender', group: 'IDENTITY' },
    { key: 'olympiadLevel', header: 'Olympiad level', group: 'PROTECTED' },
    { key: 'programme', header: 'Programme', group: 'PROTECTED' },
    { key: 'examination', header: 'Examination', group: 'PROTECTED' },
    { key: 'round', header: 'Examination round', group: 'PROTECTED' },
    ...qs.map((q): SheetColumn => ({ key: `q${q.order}`, header: `Q${q.order} (max ${q.maxMarks})`, group: 'MARKS', questionId: q.id, order: q.order, maxMarks: q.maxMarks })),
    { key: 'total', header: 'Total marks', group: 'PROTECTED' },
    { key: 'maxTotal', header: 'Maximum marks', group: 'PROTECTED' },
    { key: 'markingStatus', header: 'Marking status', group: 'PROTECTED' },
    { key: 'paperLink', header: 'Paper link', group: 'PROTECTED' },
    { key: 'campStatus', header: 'Camp status', group: 'CAMP' },
    { key: 'selectionRemarks', header: 'Selection remarks', group: 'CAMP' },
    { key: 'selectionDate', header: 'Selection date', group: 'PROTECTED' },
    { key: 'remarks', header: 'Remarks', group: 'REMARKS' },
    { key: 'lastUpdated', header: 'Last updated (LMS)', group: 'PROTECTED' },
    { key: 'syncStatus', header: 'Sync status', group: 'PROTECTED' },
  ];
}

/** The question shape a layout was built for (a different shape means the sheet must be regenerated). */
export const layoutShape = (layout: SheetColumn[]) => layout.filter((c) => c.group === 'MARKS').map((c) => `${c.order}:${c.maxMarks}:${c.questionId}`).join(',');
export const questionShape = (qs: LayoutQuestion[]) => [...qs].sort((a, b) => a.order - b.order).map((q) => `${q.order}:${q.maxMarks}:${q.id}`).join(',');

/** A1 column letters for a 0-based index (0 → A, 25 → Z, 26 → AA). */
export function columnLetter(index: number): string {
  let s = '';
  let n = index + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** The text of a cell, as compared everywhere (numbers without trailing zeros, trimmed text, empty for nothing). */
export function cellText(v: CellValue | null | undefined): string {
  if (v === null || v === undefined) return '';
  // Floating-point noise removed (0.1 + 0.2 → 0.3) but never real digits: 5.555 stays 5.555, so a mark with three
  // decimals typed in a sheet is refused instead of being rounded into a valid one.
  if (typeof v === 'number') return Number.isFinite(v) ? String(Number(v.toPrecision(12))) : '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return v.trim();
}

/** A paper link formula; the URL and label are quoted for the formula language (quotes doubled). */
export function hyperlink(url: string, label = 'Open paper'): string {
  const esc = (s: string) => s.replace(/"/g, '""');
  return `=HYPERLINK("${esc(url)}","${esc(label)}")`;
}

// ── Parsing what collaborators type ────────────────────────────────────────────────────────────────────────────────

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseCamp(text: string): Parsed<CampStatus> {
  const t = text.trim().toLowerCase().replace(/[_\s]+/g, ' ');
  if (!t) return { ok: true, value: 'NOT_ASSESSED' };
  for (const s of CAMP_STATUSES) {
    if (t === CAMP_LABEL[s].toLowerCase() || t === s.toLowerCase().replace(/_/g, ' ')) return { ok: true, value: s };
  }
  return { ok: false, message: `Camp status must be one of: ${CAMP_STATUSES.map((s) => CAMP_LABEL[s]).join(', ')}.` };
}

export function parseGender(text: string): Parsed<'FEMALE' | 'MALE'> {
  const t = text.trim().toUpperCase();
  if (t === 'FEMALE' || t === 'F') return { ok: true, value: 'FEMALE' };
  if (t === 'MALE' || t === 'M') return { ok: true, value: 'MALE' };
  return { ok: false, message: 'Gender must be Female or Male.' };
}

export function parseGrade(text: string): Parsed<(typeof GRADES)[number]> {
  const t = text.trim().toUpperCase().replace(/^SENIOR\s*/, 'S').replace(/\s+/g, '');
  return (GRADES as readonly string[]).includes(t) ? { ok: true, value: t as (typeof GRADES)[number] } : { ok: false, message: 'Level must be one of S1, S2, S3, S4, S5, S6.' };
}

/** A mark from 0 to max with at most two decimals ("7.25"); the sheet's own totals are never trusted. */
export function parseMark(text: string, max: number): Parsed<number> {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { ok: false, message: `Enter a mark from 0 to ${max}, with at most two decimals.` };
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n > max) return { ok: false, message: `Enter a mark from 0 to ${max}, with at most two decimals.` };
  return { ok: true, value: n };
}

export const SCHOOL_CODE = /^\d{6}$/;

/** Split a full name the way the LMS stores it: the last word is the last name; the rest the first name. */
export function splitName(full: string): { firstName: string; lastName: string } | null {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

/** A cell holding a formula (read with valueRenderOption FORMULA, so it starts with "="): never accepted as data. */
export const isFormula = (text: string) => text.trim().startsWith("=");

/** Free text written by collaborators: control characters removed, at most `max` characters. */
export function cleanText(text: string, max = 1000): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}
