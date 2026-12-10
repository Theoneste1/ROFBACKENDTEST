/**
 * Olympiad Camp Invitations (owner 2026-12-06): the rules, with no database access (unit-tested in
 * camp-invitations.rules.spec.ts).
 *
 *  - One official template for Mathematics, Physics and Computing: an e-mail subject and a letter body with
 *    {{placeholders}}. The body is plain text with three marks: a blank line between paragraphs, "- " for a bullet and
 *    **bold**. It is parsed BEFORE the values are put in, so a name or a school can never change the formatting.
 *  - Each invitation gets a reference number (ROF/CAMP/2026/MATH/0007) and a private confirmation link; only the
 *    SHA-256 of the link's code is stored.
 */
import { createHash, randomBytes } from 'crypto';

/** Every placeholder the template may use (owner's list, plus the reference, the date and the first name). */
export const PLACEHOLDERS = {
  student_name: "The student's full name",
  student_first_name: "The student's first name",
  school_name: "The student's school",
  school_district: "The district of the student's school (empty when unknown)",
  subject: 'The Olympiad subject (Mathematics, Physics or Computing)',
  teacher_name: "The school's Olympiad coordinator (or \"the School Olympiad Coordinator\" when the school has none)",
  camp_name: "The camp's name",
  camp_dates: "The camp's dates",
  venue: 'The venue',
  reporting_date: 'The reporting date',
  reporting_time: 'The reporting time',
  confirmation_link: "The student's private attendance confirmation link",
  confirmation_deadline: 'The last day to confirm attendance',
  reference_number: "The letter's reference number",
  letter_date: 'The date of the letter',
  signature: 'The signature (on a line of its own): drawn in the letter (PDF), left out of the e-mail text',
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;
export type LetterValues = Record<Placeholder, string>;

/** The placeholders the template must contain: a student must always receive their confirmation link. */
export const REQUIRED_IN_BODY: readonly Placeholder[] = ['confirmation_link'];
export const REQUIRED_IN_SUBJECT: readonly Placeholder[] = ['subject'];

export const NO_COORDINATOR = 'the School Olympiad Coordinator';
export const CONTACT = { name: 'Theoneste Nsanzabarinda', email: 'theoneste.sanzabarinda@aims.ac.rw', whatsapp: '+250 780 850 611' } as const;
export const ROF_WEBSITE = 'https://www.rwandaolympiadfoundation.org';

export const DEFAULT_SUBJECT = 'Congratulations! You have been selected for the {{subject}} Olympiad Camp';

export const DEFAULT_BODY = `Ref: {{reference_number}}
Date: {{letter_date}}

To: {{student_name}}
{{school_name}}
Through: {{teacher_name}}

**Selection for the {{subject}} Olympiad Camp**

Dear {{student_name}},

On behalf of the Rwanda Olympiad Foundation (ROF), we are delighted to congratulate you on your outstanding performance in the Rwanda Olympiad Programme. Following this year's {{subject}} Olympiad, you have been selected to take part in the {{camp_name}}.

Your selection places you among the most promising young {{subject}} students in Rwanda. The camp brings together talented students for intensive training with experienced coaches, challenging problems and new friendships, and it is an important step towards representing Rwanda at regional and international Olympiads.

**Camp details**
- Camp: {{camp_name}}
- Dates: {{camp_dates}}
- Venue: {{venue}}
- Reporting: {{reporting_date}} at {{reporting_time}}

**Please confirm your attendance**
Please tell us whether you will attend, and your expected arrival date and time, by {{confirmation_deadline}}, using your personal link:
{{confirmation_link}}

**To the School Olympiad Coordinator**
This letter is sent to the student through you. We kindly ask you to:
- Inform {{student_name}} of this selection.
- Share this letter with the student's parents or guardians.
- Help the student complete the attendance confirmation form.
- Make sure the student submits the expected arrival information before {{confirmation_deadline}}.

**Questions**
Students, parents or guardians and teachers who have questions or need clarification are welcome to contact:
${CONTACT.name}
Email: ${CONTACT.email}
WhatsApp: ${CONTACT.whatsapp}

Website: ${ROF_WEBSITE}

Once again, congratulations. We look forward to welcoming you to the camp.

Yours sincerely,

Rwanda Olympiad Foundation`;

// ── Parsing and rendering ─────────────────────────────────────────────────────────────────────────────────────────

export interface Run { text: string; bold: boolean }
export type Line = Run[];
export type Block = { kind: 'paragraph'; lines: Line[] } | { kind: 'bullet'; runs: Line } | { kind: 'signature' };

const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
/** A line with only the signature placeholder (spaces and ** around it allowed). */
const SIGNATURE_LINE = /^\s*(\*\*)?\s*\{\{\s*signature\s*\}\}\s*(\*\*)?\s*$/;

/** The placeholders a text uses, in order of first use. */
export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))];
}

export interface TemplateProblems { unknown: string[]; missing: string[]; tooLong: boolean; empty: boolean }

export const MAX_SUBJECT = 200;
export const MAX_BODY = 20_000;

export function templateProblems(subject: string, body: string): TemplateProblems {
  const known = new Set(Object.keys(PLACEHOLDERS));
  const unknown = [...new Set([...placeholdersIn(subject), ...placeholdersIn(body)].filter((p) => !known.has(p)))];
  const missing = [
    ...REQUIRED_IN_SUBJECT.filter((p) => !placeholdersIn(subject).includes(p)).map((p) => `subject: {{${p}}}`),
    ...REQUIRED_IN_BODY.filter((p) => !placeholdersIn(body).includes(p)).map((p) => `body: {{${p}}}`),
  ];
  return { unknown, missing, tooLong: subject.length > MAX_SUBJECT || body.length > MAX_BODY, empty: !subject.trim() || !body.trim() };
}

/** Split one line of template text into bold and plain runs ("**" toggles bold; an unmatched "**" stays as text). */
function runsOf(line: string): Line {
  const parts = line.split('**');
  if (parts.length % 2 === 0) return [{ text: line, bold: false }];   // unbalanced: no bold at all
  return parts.map((text, i) => ({ text, bold: i % 2 === 1 })).filter((r) => r.text.length > 0);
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
  const run = (r: Run): Run => ({ text: fill(r.text, values), bold: r.bold });
  return blocks.map((b): Block => {
    if (b.kind === 'signature') return b;
    return b.kind === 'bullet' ? { kind: 'bullet', runs: b.runs.map(run) } : { kind: 'paragraph', lines: b.lines.map((l) => l.map(run)) };
  });
}

/** The letter as plain text (for the e-mail): paragraphs separated by blank lines, bullets as "• ", no bold marks. */
export function blocksToText(blocks: Block[]): string {
  const lineText = (l: Line) => l.map((r) => r.text).join('');
  const out: string[] = [];
  blocks.forEach((b, i) => {
    if (b.kind === 'signature') return;   // an image: in the PDF only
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

/** A new private link code (sent once, in the e-mail) and the hash that is stored. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}
export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
/** A well-formed link code (43 base64url characters); anything else is refused before any lookup. */
export const isTokenShape = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

/** An address the e-mail service can use (a placeholder address such as "…@rof.local" in tests still counts). */
export const isUsableEmail = (email: string | null | undefined): email is string => !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

// ── Answers ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ResponseInput {
  attending: boolean;
  arrivalDate?: string | null;
  arrivalTime?: string | null;
  contactPhone?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
  notes?: string | null;
}

/**
 * What is wrong with an answer: attending needs the expected arrival date and time, and the parent's or guardian's name
 * and phone number (owner 2026-12-10: "they will confirm the parents' details when they are confirming their attendance").
 */
export function responseProblems(r: ResponseInput): string[] {
  const problems: string[] = [];
  if (r.attending) {
    if (!r.arrivalDate || !/^\d{4}-\d{2}-\d{2}$/.test(r.arrivalDate) || Number.isNaN(Date.parse(`${r.arrivalDate}T00:00:00Z`))) problems.push('arrivalDate');
    if (!r.arrivalTime || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.arrivalTime)) problems.push('arrivalTime');
    if (!r.guardianName?.trim()) problems.push('guardianName');
    if (!r.guardianPhone?.trim()) problems.push('guardianPhone');
  }
  return problems;
}
