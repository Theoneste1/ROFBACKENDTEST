/**
 * Marks with up to two decimals (owner 2026-11-29): the marks a marker GIVES (a question's marks, a paper's total, a
 * decision, an adjustment) may be 7.25; the maxima of tests and questions stay whole numbers.
 *
 * The database keeps them as numeric(7,2) (exact); Prisma reads them as Decimal objects. Everything in the code works
 * with plain numbers: convert at the read with `toMarks`, add with `sumMarks` (in whole hundredths, so 0.1 + 0.2 is 0.3),
 * round with `roundMarks` (half up, two decimals). `Decimal.prototype.toJSON` returns a number (src/prisma/
 * decimal-json.ts), so API responses and audit metadata carry numbers, never strings.
 */

/** Anything Prisma or raw SQL may hand back for a marks column. */
export type MarksValue = { toString(): string } | number | string | null | undefined;

/** A marks value as a number (null stays null). */
export function toMarks(v: MarksValue): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  const n = Number(v.toString());
  return Number.isFinite(n) ? n : null;
}

/** A marks value as a number; null counts as 0. */
export function toMarks0(v: MarksValue): number {
  return toMarks(v) ?? 0;
}

/** Whole hundredths of a mark (7.25 → 725); exact for every value with at most two decimals. */
export function hundredths(n: number): number {
  return Math.round(n * 100);
}

/** The sum of marks, exact to two decimals (nulls count as 0). */
export function sumMarks(values: Iterable<MarksValue>): number {
  let h = 0;
  for (const v of values) h += hundredths(toMarks0(v));
  return h / 100;
}

/** Rounded half up to two decimals (2.345 → 2.35; 2.344 → 2.34). Marks are never negative. */
export function roundMarks(n: number): number {
  // The small nudge absorbs binary representation error (2.345 is 2.34499999… as a double) without moving real values.
  return Math.floor(n * 100 + 0.5 + 1e-9) / 100;
}

/** Two marks values are the same (Decimal, number or null). */
export function sameMarks(a: MarksValue, b: MarksValue): boolean {
  const x = toMarks(a), y = toMarks(b);
  if (x === null || y === null) return x === y;
  return hundredths(x) === hundredths(y);
}

/** A number of marks a marker may give: finite, 0 or more, at most two decimals. */
export function isMarksNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
}

/** The plain-words rule, for error messages. */
export const MARKS_RULE = 'Marks are numbers from 0, with at most two decimals (for example 7.25).';
