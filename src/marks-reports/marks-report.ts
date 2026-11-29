/**
 * Programme marks report (owner 2026-11-29) — the PURE rules, shared by the preview, the Excel and the PDF so they can
 * never disagree:
 *   - an unmarked (or not yet approved) question shows "—"; a marked-and-approved zero shows 0;
 *   - the total is shown ONLY when every question has a FINAL APPROVED mark (otherwise "—"); proposed, returned or
 *     under-review marks never count;
 *   - question analysis and summaries use approved marks only, and state the population they are computed over.
 * Marks are added in whole hundredths (src/test-management/marks.ts), so 0.1 + 0.2 is 0.3.
 */
import { hundredths } from '../test-management/marks.js';

export const DASH = '—';

/** A question's marking state as the report shows it (both marking modes map to these). */
export type QuestionState = 'NOT_ASSIGNED' | 'AWAITING_MARKING' | 'IN_PROGRESS' | 'SUBMITTED_FOR_REVIEW' | 'RETURNED' | 'APPROVED';

export const STATE_LABEL: Record<QuestionState, string> = {
  NOT_ASSIGNED: 'Not assigned',
  AWAITING_MARKING: 'Awaiting marking',
  IN_PROGRESS: 'Marking in progress',
  SUBMITTED_FOR_REVIEW: 'Submitted for review',
  RETURNED: 'Returned for correction',
  APPROVED: 'Approved',
};

/** Question-level marking: the state of a question from its FIRST-round task (none: not assigned). */
export function questionTaskState(status: string | null | undefined): QuestionState {
  switch (status) {
    case undefined: case null: case 'CLOSED': case 'CANCELLED': return 'NOT_ASSIGNED';
    case 'NOT_STARTED': return 'AWAITING_MARKING';
    case 'IN_PROGRESS': return 'IN_PROGRESS';
    case 'SUBMITTED': case 'UNDER_REVIEW': case 'AWAITING_SECOND': return 'SUBMITTED_FOR_REVIEW';
    case 'RETURNED': return 'RETURNED';
    case 'APPROVED': return 'APPROVED';
    default: return 'NOT_ASSIGNED';
  }
}

/** Paper-level marking: every question of the paper shares the paper's state. */
export function paperState(submissionStatus: string): QuestionState {
  switch (submissionStatus) {
    case 'SUBMITTED': return 'NOT_ASSIGNED';
    case 'ASSIGNED': return 'AWAITING_MARKING';
    case 'MARKING_IN_PROGRESS': return 'IN_PROGRESS';
    case 'MARKED': case 'AWAITING_SECOND_MARKING': return 'SUBMITTED_FOR_REVIEW';
    case 'RETURNED': return 'RETURNED';
    case 'APPROVED': case 'PUBLISHED': return 'APPROVED';
    default: return 'NOT_ASSIGNED';
  }
}

/** One question of one paper: its state and its FINAL approved mark (null unless approved). */
export interface QuestionCell { state: QuestionState; approved: number | null }

/** The official total: the sum of the approved marks when EVERY question is approved; otherwise null ("—"). */
export function officialTotal(cells: QuestionCell[]): number | null {
  if (cells.length === 0) return null;
  let h = 0;
  for (const c of cells) {
    if (c.state !== 'APPROVED' || c.approved === null) return null;
    h += hundredths(c.approved);
  }
  return h / 100;
}

/** How the whole paper stands: every question approved, some work done, or nothing started yet. */
export type PaperProgress = 'COMPLETE' | 'IN_PROGRESS' | 'NOT_STARTED';
export function paperProgress(cells: QuestionCell[]): PaperProgress {
  if (cells.length > 0 && cells.every((c) => c.state === 'APPROVED' && c.approved !== null)) return 'COMPLETE';
  if (cells.some((c) => c.state !== 'NOT_ASSIGNED' && c.state !== 'AWAITING_MARKING')) return 'IN_PROGRESS';
  return 'NOT_STARTED';
}
export const PROGRESS_LABEL: Record<PaperProgress, string> = { COMPLETE: 'Fully marked', IN_PROGRESS: 'Marking in progress', NOT_STARTED: 'Not started' };

/** A mark as the report prints it: "—" when there is none (never 0), otherwise the number (7.5, not 7.50). */
export function markText(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return DASH;
  return String(Math.round(v * 100) / 100);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? round2((part * 100) / whole) : null);

/** Per-question performance from APPROVED marks only; percentages are of the students whose question is approved. */
export interface QuestionAnalysis {
  order: number; prompt: string; maxMarks: number;
  submitted: number; approved: number; awaiting: number;
  average: number | null; highest: number | null; lowest: number | null;
  zeroCount: number; zeroPercent: number | null; fullCount: number; fullPercent: number | null;
}
export function analyseQuestion(q: { order: number; prompt: string; maxMarks: number }, cells: QuestionCell[]): QuestionAnalysis {
  const marks = cells.filter((c) => c.state === 'APPROVED' && c.approved !== null).map((c) => c.approved as number);
  const n = marks.length;
  const sumH = marks.reduce((s, m) => s + hundredths(m), 0);
  const zero = marks.filter((m) => hundredths(m) === 0).length;
  const full = marks.filter((m) => hundredths(m) === hundredths(q.maxMarks)).length;
  return {
    order: q.order, prompt: q.prompt, maxMarks: q.maxMarks,
    submitted: cells.length, approved: n, awaiting: cells.length - n,
    average: n ? round2(sumH / 100 / n) : null,
    highest: n ? Math.max(...marks) : null,
    lowest: n ? Math.min(...marks) : null,
    zeroCount: zero, zeroPercent: pct(zero, n), fullCount: full, fullPercent: pct(full, n),
  };
}

/** The population statement shown with every percentage. */
export const ANALYSIS_POPULATION =
  'Averages, highest, lowest and percentages use only FINAL APPROVED marks; percentages are of the students whose question is approved (the "Approved" column). Unmarked, proposed and unapproved marks are excluded.';

/** Bands of the official total as a share of the test's maximum (fully marked papers only). */
export function totalBand(total: number, max: number): string {
  if (max <= 0) return 'Unknown';
  const p = (total * 100) / max;
  if (p < 25) return '0–24%';
  if (p < 50) return '25–49%';
  if (p < 75) return '50–74%';
  return '75–100%';
}
export const BANDS = ['0–24%', '25–49%', '50–74%', '75–100%'] as const;

export interface GroupSummary { group: string; students: number; fullyMarked: number; averageTotal: number | null }
/** Students per group (school, level …), how many are fully marked, and the average OFFICIAL total of those. */
export function summariseBy<T>(rows: T[], key: (r: T) => string, total: (r: T) => number | null): GroupSummary[] {
  const m = new Map<string, { n: number; done: number; h: number }>();
  for (const r of rows) {
    const k = key(r) || DASH;
    const g = m.get(k) ?? { n: 0, done: 0, h: 0 };
    g.n += 1;
    const t = total(r);
    if (t !== null) { g.done += 1; g.h += hundredths(t); }
    m.set(k, g);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([group, g]) => ({ group, students: g.n, fullyMarked: g.done, averageTotal: g.done ? round2(g.h / 100 / g.done) : null }));
}
