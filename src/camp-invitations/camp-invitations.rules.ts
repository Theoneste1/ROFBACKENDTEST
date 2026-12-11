/**
 * Olympiad Camp Invitations (owner 2026-12-06): the rules, with no database access (unit-tested in
 * camp-invitations.rules.spec.ts).
 *
 *  - One official template for Mathematics, Physics and Computing: an e-mail subject and a letter body with
 *    {{placeholders}}. The body is plain text with three marks: a blank line between paragraphs, "- " for a bullet and
 *    **bold**. It is parsed BEFORE the values are put in, so a name or a school can never change the formatting.
 *  - Each published invitation gets a reference number (ROF/CAMP/2026/MATH/0007); the student confirms in the LMS,
 *    signed in (owner 2026-12-11), at /student/camp-confirmation/<invitation id>.
 */

/** Every placeholder the template may use (owner's list, plus the reference, the date and the first name). */
export const PLACEHOLDERS = {
  student_name: "The student's full name",
  student_first_name: "The student's first name",
  school_name: "The student's school",
  school_district: "The district of the student's school (empty when unknown)",
  subject: "The student's camp subject (Mathematics, Physics or Computing)",
  camp_name: "The camp's name",
  camp_dates: "The camp's dates",
  venue: 'The venue',
  reporting_date: 'The expected arrival date',
  reporting_time: 'The expected arrival time',
  confirmation_link: "The link to the student's invitation in the LMS",
  confirmation_deadline: 'The last day to confirm attendance',
  reference_number: "The letter's reference number",
  letter_date: 'The date of the letter',
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;
export type LetterValues = Record<Placeholder, string>;

/** Nothing is required: the letter's design always shows the camp details and the confirmation link and deadline. */
export const REQUIRED_IN_BODY: readonly Placeholder[] = [];
export const REQUIRED_IN_SUBJECT: readonly Placeholder[] = [];

export const ROF_WEBSITE = 'https://www.rwandaolympiadfoundation.org';
/** The foundation's postal address, as on the official ROF letterhead (owner-provided "ROF Letterhead.pdf", 2026-12-06). */
export const ROF_ADDRESS = '17 KN 16 Ave, Kiyovu, Nyarugenge, Kigali · P.O. Box 7150, Kigali, Rwanda';

/** The student's e-mail subject (owner 2026-12-11: "Congratulations! You have been selected for the ROF Physics December Camp."). */
export const DEFAULT_SUBJECT = 'Congratulations! You have been selected for the ROF {{camp_name}}';

/**
 * The letter's text (the designed letter adds the title, the student's name, the camp details, the confirmation box,
 * the closing and the signature around it). Plain text: a blank line between paragraphs, "- " for a bullet, **bold**,
 * *italic*, and {{camp_details}} on a line of its own where the Camp Details and What to Bring lists go (after the text
 * when it is missing), as on the foundation's camp letters.
 */
export const DEFAULT_BODY = `Congratulations on reaching this stage! Out of the many participants in this year's Rwanda National Olympiad competition, you are among the students who performed exceptionally well at the national level. We, the Rwanda Olympiad foundation family, are proud of your achievement, and herein, we are inviting you to attend the Olympiad December camp.
**{{camp_name}}!** is specially designed
*to connect you with like-minded peers and mentors, and to provide you with an opportunity to enhance your problem-solving skills.*
Please note that, your selection is a recognition of your talent, courage, and genuine passion for
*problem-solving, keep it up!*

{{camp_details}}

Rwanda Olympiad Foundation will provide accommodation, meals, training materials, and full support during the camp. Be ready to challenge yourself, work with peers, and grow together.`;

/** The letter's closing line, above the signature. */
export const CLOSING = 'We look forward to welcoming you to the Rwanda Olympiad community!';
/** The person students may WhatsApp with questions, as on the foundation's camp letters. */
export const QUESTIONS_PERSON = 'Theoneste';

// ── Parsing and rendering ─────────────────────────────────────────────────────────────────────────────────────────

export interface Run { text: string; bold: boolean; italic?: boolean }
export type Line = Run[];
export type Block = { kind: 'paragraph'; lines: Line[] } | { kind: 'bullet'; runs: Line } | { kind: 'signature' } | { kind: 'details' };

const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
/** A line with only the signature placeholder (spaces and ** around it allowed). */
/** A line with only {{camp_details}}: where the camp details and what to bring go. */
const DETAILS_LINE = /^\s*\{\{\s*camp_details\s*\}\}\s*$/;
/** Layout markers, not values: allowed in the body, never filled in. */
const MARKERS = new Set(['camp_details', 'signature']);
const SIGNATURE_LINE = /^\s*(\*\*)?\s*\{\{\s*signature\s*\}\}\s*(\*\*)?\s*$/;   // older templates: ignored by the design

/** The placeholders a text uses, in order of first use. */
export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))];
}

export interface TemplateProblems { unknown: string[]; missing: string[]; tooLong: boolean; empty: boolean }

export const MAX_SUBJECT = 200;
export const MAX_BODY = 20_000;

export function templateProblems(subject: string, body: string): TemplateProblems {
  const known = new Set(Object.keys(PLACEHOLDERS));
  const unknown = [...new Set([...placeholdersIn(subject), ...placeholdersIn(body).filter((p) => !MARKERS.has(p))].filter((p) => !known.has(p)))];
  const missing = [
    ...REQUIRED_IN_SUBJECT.filter((p) => !placeholdersIn(subject).includes(p)).map((p) => `subject: {{${p}}}`),
    ...REQUIRED_IN_BODY.filter((p) => !placeholdersIn(body).includes(p)).map((p) => `body: {{${p}}}`),
  ];
  return { unknown, missing, tooLong: subject.length > MAX_SUBJECT || body.length > MAX_BODY, empty: !subject.trim() || !body.trim() };
}

/** Italic runs of a text ("*" toggles italic; an unmatched "*" stays as text). */
function italicsOf(text: string, bold: boolean): Run[] {
  const parts = text.split('*');
  if (parts.length % 2 === 0) return [{ text, bold }];
  return parts.map((t, i) => ({ text: t, bold, ...(i % 2 === 1 && { italic: true }) })).filter((r) => r.text.length > 0);
}

/** Split one line of template text into runs: "**" toggles bold, then "*" italic (an unmatched marker stays as text). */
function runsOf(line: string): Line {
  const parts = line.split('**');
  if (parts.length % 2 === 0) return [{ text: line, bold: false }];   // unbalanced: no formatting at all
  return parts.flatMap((text, i) => italicsOf(text, i % 2 === 1)).filter((r) => r.text.length > 0);
}

/** The template body as blocks (paragraphs of lines, and bullets), with the placeholders still in the runs. */
export function parseBody(body: string): Block[] {
  const blocks: Block[] = [];
  let para: Line[] = [];
  const flush = () => { if (para.length) blocks.push({ kind: 'paragraph', lines: para }); para = []; };
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flush(); continue; }
    // A line with only {{signature}}: the signature image (owner 2026-12-10), a block of its own.
    if (SIGNATURE_LINE.test(line)) { flush(); blocks.push({ kind: 'signature' }); continue; }
    if (DETAILS_LINE.test(line)) { flush(); blocks.push({ kind: 'details' }); continue; }
    const bullet = /^\s*[-•]\s+(.*)$/.exec(line);
    if (bullet) { flush(); blocks.push({ kind: 'bullet', runs: runsOf(bullet[1]) }); continue; }
    para.push(runsOf(line.trim()));
  }
  flush();
  return blocks;
}

/** Control characters never reach a letter or an e-mail. */
const clean = (s: string) => s.replace(/\p{Cc}/gu, ' ').trim();

/** Put the values into a text (a placeholder without a value stays visible, so it is noticed in the preview). */
export function fill(text: string, values: Partial<LetterValues>): string {
  return text.replace(PLACEHOLDER_RE, (whole, name: string) => {
    const v = values[name as Placeholder];
    return v === undefined || v === null ? whole : clean(String(v));
  });
}

export function fillBlocks(blocks: Block[], values: Partial<LetterValues>): Block[] {
  const run = (r: Run): Run => ({ ...r, text: fill(r.text, values) });
  return blocks.map((b): Block => {
    if (b.kind === 'signature' || b.kind === 'details') return b;
    return b.kind === 'bullet' ? { kind: 'bullet', runs: b.runs.map(run) } : { kind: 'paragraph', lines: b.lines.map((l) => l.map(run)) };
  });
}

/** The letter as plain text (for the e-mail): paragraphs separated by blank lines, bullets as "• ", no bold marks. */
export function blocksToText(blocks: Block[]): string {
  const lineText = (l: Line) => l.map((r) => r.text).join('');
  const out: string[] = [];
  blocks.forEach((b, i) => {
    if (b.kind === 'signature' || b.kind === 'details') return;   // the image and the camp lists: in the PDF only
    if (b.kind === 'bullet') {
      out.push(`• ${lineText(b.runs)}`);
      if (blocks[i + 1]?.kind !== 'bullet') out.push('');
    } else {
      out.push(...b.lines.map(lineText), '');
    }
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ── Values ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const KIGALI_TZ = 'Africa/Kigali';

/** A date as letters write it, in Kigali time: "Friday, 4 December 2026". */
/** The dates as on the foundation's camp letters: "December 11, 2026" (letter date) and "16 December 2026" (deadline). */
export function formatUsDate(d: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: KIGALI_TZ, day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}
export function formatDayMonthYear(d: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: KIGALI_TZ, day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

export function formatLetterDate(d: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: KIGALI_TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

/** The short subject code of a reference number: MATHEMATICS → MATH, PHYSICS → PHYS, COMPUTING → COMP. */
export function subjectCode(disciplineCode: string): string {
  return disciplineCode.replace(/[^A-Z]/gi, '').slice(0, 4).toUpperCase() || 'GEN';
}

/** ROF/CAMP/2026/MATH/0007 */
export function referenceNumber(prefix: string, year: number, disciplineCode: string, sequence: number): string {
  return `${prefix.replace(/\/+$/, '')}/${year}/${subjectCode(disciplineCode)}/${String(sequence).padStart(4, '0')}`;
}

/** A subject's display name: the discipline's name, in title case ("MATHEMATICS" → "Mathematics"). */
export function subjectName(name: string): string {
  const n = name.trim();
  return n === n.toUpperCase() ? n.charAt(0) + n.slice(1).toLowerCase() : n;
}

/** An address the e-mail service can use (a placeholder address such as "…@rof.local" in tests still counts). */
export const isUsableEmail = (email: string | null | undefined): email is string => !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

// ── Answers ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ResponseInput {
  attending: boolean;
  arrivalDate?: string | null;
  arrivalTime?: string | null;
  arrivalPeriod?: string | null;
  contactPhone?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
  declineReason?: string | null;
  notes?: string | null;
}

export type ArrivalMode = 'EXACT_TIME' | 'PERIODS';

/**
 * What is wrong with an answer (owner 2026-12-10/11). Attending: the expected arrival date, and the exact time or one of
 * the camp's arrival periods (as the camp is configured), and the parent's or guardian's name and phone number.
 * Not attending: a reason.
 */
export function responseProblems(r: ResponseInput, camp: { arrivalMode: ArrivalMode; arrivalPeriods: readonly string[] }): string[] {
  const problems: string[] = [];
  if (r.attending) {
    if (!r.arrivalDate || !/^\d{4}-\d{2}-\d{2}$/.test(r.arrivalDate) || Number.isNaN(Date.parse(`${r.arrivalDate}T00:00:00Z`))) problems.push('arrivalDate');
    if (camp.arrivalMode === 'PERIODS') {
      if (!r.arrivalPeriod || !camp.arrivalPeriods.includes(r.arrivalPeriod)) problems.push('arrivalPeriod');
    } else if (!r.arrivalTime || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.arrivalTime)) {
      problems.push('arrivalTime');
    }
    if (!r.guardianName?.trim()) problems.push('guardianName');
    if (!r.guardianPhone?.trim()) problems.push('guardianPhone');
  } else if (!r.declineReason?.trim()) {
    problems.push('declineReason');
  }
  return problems;
}

/** The expected arrival as a sentence for the letter and the e-mails. */
export function arrivalText(camp: { reportingDate: string; reportingTime: string; arrivalMode: ArrivalMode; arrivalPeriods: readonly string[] }): string {
  const when = [camp.reportingDate, camp.reportingTime].filter((x) => x.trim()).join(', ');
  return camp.arrivalMode === 'PERIODS' && camp.arrivalPeriods.length
    ? `${when} (arrival periods: ${camp.arrivalPeriods.join('; ')})`
    : when;
}

/** The letter's subject line: "Invitation to the Physics December Camp 2026" (owner 2026-12-11: as on the foundation's letters). */
export function letterTitle(campName: string): string {
  return `Invitation to the ${campName.replace(/^the\s+/i, '')}`;
}
