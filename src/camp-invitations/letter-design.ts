/**
 * The camp invitation letter, one A4 page per student, drawn with pdf-lib to look like the foundation's camp letters
 * (owner 2026-12-11: "use the letter exactly the one I shared"):
 *
 *   the logo and the foundation's contacts · a rule · Date, To, Address, Cc · Subject · a rule · Dear …, ·
 *   the letter text (the editable template, with Camp Details and What to Bring where it says {{camp_details}}) ·
 *   the confirmation link · questions · closing · Warm regards, the signature and the signatory · footer.
 *
 * Everything shown comes from the data given (camp configuration, the student, the foundation's settings): nothing is
 * invented here. The layout fits one page: it tries a few type sizes, largest first, and only when even the smallest
 * does not fit (a very long letter) does it continue on a second page.
 */
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';

import type { Block, Line } from './camp-invitations.rules.js';

/** What one letter shows. Frozen at publication (CampInvitation.values), so a sent letter never changes. */
export interface LetterData {
  reference: string;
  date: string;
  /** The subject line: "Invitation to the Physics December Camp 2026". */
  title: string;
  student: { name: string; school: string; district: string };
  subject: string;
  greeting: string;
  /** The template's text, already filled in (paragraphs and bullets; bold allowed). */
  blocks: Block[];
  camp: {
    name: string;
    dates: string;
    venue: string;
    arrival: string;
    /** The departure (date and time), when the camp gives one. */
    departure?: string | null;
    arrivalInstructions: string | null;
    additionalInstructions: string | null;
    /** What the student brings (one item per bullet). */
    whatToBring?: string[];
  };
  /** The student's own link, and the LMS address shown in words ("lms.rwandaolympiadfoundation.org"). */
  confirmation: { deadline: string; link: string; arrivalNote: string; site?: string };
  /** "If you have any questions, contact us at … or WhatsApp … at …" (the support contacts of the settings). */
  questions?: { email: string | null; whatsapp: string | null; person: string | null };
  signatory: { name: string; title: string } | null;
  closing: string;
  contact: { address: string | null; email: string | null; phone: string | null; website: string | null };
}

export interface LetterAssets {
  logoJpeg: Uint8Array;
  signaturePng: Uint8Array | null;
}

// ── Colours (as on the foundation's camp letters) ────────────────────────────────────────────────────────────────
const INK = rgb(0, 0, 0);
const RULE = rgb(0.62, 0.62, 0.62);
const BULLET = rgb(0.29, 0.44, 0.69);
const ACCENT = rgb(0.2, 0.33, 0.49);   // the camp's name in the text
const LINK = rgb(0.1, 0.4, 0.8);
const SHADE = rgb(0.94, 0.95, 0.97);   // the school letter's table header

type HasContact = { contact: LetterData['contact'] };

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 57;
const WIDTH = PAGE.width - 2 * MARGIN;
const FOOTER_TOP = 64;   // the footer block occupies the bottom of the page up to here

interface Fonts { serif: PDFFont; serifBold: PDFFont; serifItalic: PDFFont; serifBoldItalic: PDFFont }
interface Scale { body: number; leading: number; gap: number }

/** Largest first; the last one may continue on a second page. */
const SCALES: Scale[] = [
  { body: 11, leading: 13.9, gap: 5.5 },
  { body: 10.5, leading: 13.3, gap: 5 },
  { body: 10, leading: 12.7, gap: 4.5 },
  { body: 9.5, leading: 12, gap: 4 },
];

/** The characters the standard PDF fonts can draw; anything else becomes "?" (a name is never dropped silently). */
function drawable(font: PDFFont, s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    try { font.encodeText(ch); out += ch; } catch { out += '?'; }
  }
  return out;
}

/**
 * The drawn width of a text. pdf-lib's widthOfTextAtSize applies kerning pairs ("Yo", "P.", "AT") but drawText does not
 * kern: measuring with it made such words wider than measured and swallowed the following space. Measure character by
 * character, as drawn.
 */
function textWidth(font: PDFFont, text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += font.widthOfTextAtSize(ch, size);
  return w;
}

interface Word { text: string; font: PDFFont; size: number; color: ReturnType<typeof rgb>; link: boolean; space: boolean; href?: string }

/** Wrap runs into rows of words that fit `max` (a word longer than the line is broken by characters). */
function wrap(runs: { text: string; font: PDFFont; size: number; color?: ReturnType<typeof rgb>; href?: string }[], max: number): Word[][] {
  const words: Word[] = [];
  for (const r of runs) {
    for (const piece of drawable(r.font, r.text).split(/(\s+)/)) {
      if (!piece) continue;
      const space = /^\s+$/.test(piece);
      words.push({ text: space ? ' ' : piece, font: r.font, size: r.size, color: r.color ?? INK, link: !space && (!!r.href || /^https?:\/\//i.test(piece)), space, href: r.href });
    }
  }
  const rows: Word[][] = [];
  let row: Word[] = [];
  let width = 0;
  const push = () => { while (row.length && row[row.length - 1].space) row.pop(); if (row.length) rows.push(row); row = []; width = 0; };
  for (const w of words) {
    const ww = textWidth(w.font, w.text, w.size);
    if (w.space) { if (row.length) { row.push(w); width += ww; } continue; }
    if (width + ww > max && row.length) push();
    if (ww > max) {
      let chunk = '';
      for (const ch of w.text) {
        if (textWidth(w.font, chunk + ch, w.size) > max && chunk) { row.push({ ...w, text: chunk }); push(); chunk = ''; }
        chunk += ch;
      }
      row.push({ ...w, text: chunk });
      width = textWidth(w.font, chunk, w.size);
      continue;
    }
    row.push(w);
    width += ww;
  }
  push();
  return rows;
}

const rowWidth = (row: Word[]) => row.reduce((s, w) => s + textWidth(w.font, w.text, w.size), 0);

/** Make a drawn link clickable (a URI annotation over the text). */
function addLink(page: PDFPage, url: string, x: number, y: number, w: number, h: number) {
  const ctx = page.doc.context;
  const annot = ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [x, y - 2, x + w, y + h], Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
  });
  const ref = ctx.register(annot);
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (annots && 'push' in (annots as object)) (annots as unknown as { push: (r: unknown) => void }).push(ref);
  else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
}

class Writer {
  page: PDFPage;
  y: number;
  pages = 1;

  constructor(private readonly doc: PDFDocument, private readonly f: Fonts, private readonly allowNewPage: boolean) {
    this.page = doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height;
  }

  /** Space left above the footer. */
  room() { return this.y - FOOTER_TOP + 12; }   // down to just above the footer rule, as on the foundation's letters

  /** Ensure `h` points are free; returns false (overflow) when a new page is not allowed. */
  need(h: number): boolean {
    if (this.room() >= h) return true;
    if (!this.allowNewPage) return false;
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.pages += 1;
    this.y = PAGE.height - MARGIN;
    return true;
  }

  rows(rows: Word[][], x: number, leading: number, opts: { center?: boolean; maxWidth?: number } = {}): boolean {
    for (const row of rows) {
      if (!this.need(leading)) return false;
      this.y -= leading;
      let cx = opts.center ? x + ((opts.maxWidth ?? WIDTH) - rowWidth(row)) / 2 : x;
      for (const w of row) {
        const ww = textWidth(w.font, w.text, w.size);
        if (!w.space) {
          this.page.drawText(w.text, { x: cx, y: this.y, size: w.size, font: w.font, color: w.link ? LINK : w.color });
          if (w.link) addLink(this.page, w.href ?? w.text, cx, this.y, ww, w.size);
        }
        cx += ww;
      }
    }
    return true;
  }
}

/** The header, as on the foundation's camp letters: the logo on the left, the name and contacts right-aligned, a rule. */
function header(page: PDFPage, f: Fonts, d: HasContact, logo: PDFImage): number {
  const logoW = 168;
  const logoH = (logo.height / logo.width) * logoW;
  const top = PAGE.height - 30;
  page.drawImage(logo, { x: MARGIN - 2, y: top - logoH - 8, width: logoW, height: logoH });
  const lines = ['Rwanda Olympiad Foundation', ...(d.contact.address?.split(' · ') ?? [])];
  if (d.contact.phone) lines.push(`WhatsApp: ${d.contact.phone}`);
  if (d.contact.email) lines.push(`Email: ${d.contact.email}`);
  if (d.contact.website) lines.push(`Website: ${fullUrl(d.contact.website)}`);
  let ly = top - 12;
  for (const l of lines) {
    for (const row of wrap([{ text: l, font: f.serif, size: 8.6 }], 250)) {
      page.drawText(row.map((w) => w.text).join(''), { x: PAGE.width - MARGIN - rowWidth(row), y: ly, size: 8.6, font: f.serif, color: INK });
      ly -= 12.8;
    }
  }
  const bottom = Math.min(top - logoH - 8, ly + 6) - 22;
  page.drawLine({ start: { x: MARGIN, y: bottom }, end: { x: PAGE.width - MARGIN, y: bottom }, thickness: 0.9, color: RULE });
  return bottom;
}

const fullUrl = (site: string) => (/^https?:\/\//i.test(site) ? site : `https://${site.replace(/^www\./i, '')}`);

/** Footer: a rule, the foundation's name, its address, website and e-mail (centered). Drawn on every page. */
function footer(page: PDFPage, f: Fonts, d: HasContact) {
  page.drawLine({ start: { x: MARGIN, y: FOOTER_TOP - 26 }, end: { x: PAGE.width - MARGIN, y: FOOTER_TOP - 26 }, thickness: 0.5, color: RULE });
  const name = 'Rwanda Olympiad Foundation';
  page.drawText(name, { x: (PAGE.width - textWidth(f.serif, name, 7.4)) / 2, y: FOOTER_TOP - 37, size: 7.4, font: f.serif, color: INK });
  const parts = [
    d.contact.address && `Address: ${d.contact.address.split(' · ')[0]}`,
    d.contact.website && `Website: ${fullUrl(d.contact.website)}`,
    d.contact.email && `Email: ${d.contact.email}`,
  ].filter((x): x is string => !!x).join(' | ');
  let y = FOOTER_TOP - 49;
  for (const row of wrap([{ text: parts, font: f.serif, size: 7.4 }], WIDTH)) {
    page.drawText(row.map((w) => w.text).join(''), { x: (PAGE.width - rowWidth(row)) / 2, y, size: 7.4, font: f.serif, color: INK });
    y -= 9;
  }
}

function linesOf(block: Block): Line[] {
  if (block.kind === 'paragraph') return block.lines;
  if (block.kind === 'bullet') return [block.runs];
  return [];
}

type Runs = Parameters<typeof wrap>[0];

/** Lay out the whole letter at one scale. Returns false when it does not fit (and new pages are not allowed). */
function layout(w: Writer, f: Fonts, d: LetterData, logo: PDFImage, signature: PDFImage | null, s: Scale): boolean {
  w.y = header(w.page, f, d, logo);
  const plain = (text: string, font = f.serif, color = INK): Runs[number] => ({ text, font, size: s.body, color });
  const para = (runs: Runs, indent = 0, leading = s.leading) => w.rows(wrap(runs, WIDTH - indent), MARGIN + indent, leading);
  const bullet = (runs: Runs): boolean => {
    if (!w.need(s.leading)) return false;
    w.page.drawText('•', { x: MARGIN + 5, y: w.y - s.leading, size: s.body, font: f.serif, color: BULLET });
    return para(runs, 23);
  };
  const runFont = (r: { bold: boolean; italic?: boolean }) => (r.bold && r.italic ? f.serifBoldItalic : r.bold ? f.serifBold : r.italic ? f.serifItalic : f.serif);

  // The address block: date, to, address, the copy to the head of school.
  w.y -= s.gap * 2;
  const school = [d.student.school, d.student.district].filter(Boolean).join(', ');
  const block: Runs[] = [[plain(`Date: ${d.date}`)], [plain(`To: ${d.student.name}`)], [plain(`Address: ${school || '—'}`)]];
  if (d.student.school) block.push([plain(`Cc: Head of ${d.student.school}`)]);
  for (const runs of block) if (!para(runs, 0, s.leading + 2.6)) return false;

  // The subject line, between rules' worth of space, then a rule.
  w.y -= s.gap * 2.8;
  if (!para([plain(`Subject: ${d.title}`, f.serifBold)])) return false;
  w.y -= s.gap * 3;
  w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: PAGE.width - MARGIN, y: w.y }, thickness: 0.9, color: RULE });

  // Greeting.
  w.y -= s.gap * 1.5;
  if (!para([plain(d.greeting, f.serifItalic)])) return false;
  w.y -= s.gap * 1.6;

  // Camp Details and What to Bring (where the text puts {{camp_details}}, else after the text).
  const details = (): boolean => {
    w.y -= s.gap * 1.2;
    if (!para([plain('Camp Details:', f.serifBold)])) return false;
    w.y -= s.gap * 0.6;
    const rows: [string, string][] = [['Location', d.camp.venue], ['Arrival', d.camp.arrival]];
    if (d.camp.departure) rows.push(['Departure', d.camp.departure]);
    if (d.camp.arrivalInstructions) rows.push(['Arrival instructions', d.camp.arrivalInstructions.replace(/\s*\r?\n\s*/g, ' ')]);
    if (d.camp.additionalInstructions) rows.push(['Other instructions', d.camp.additionalInstructions.replace(/\s*\r?\n\s*/g, ' ')]);
    for (const [k, v] of rows) if (!bullet([plain(`${k}: `, f.serifBold), plain(v)])) return false;
    const bring = (d.camp.whatToBring ?? []).filter((x) => x.trim());
    if (bring.length) {
      w.y -= s.gap * 2.2;
      if (!para([plain('What to Bring:', f.serifBold)])) return false;
      w.y -= s.gap * 0.9;
      for (const item of bring) if (!bullet([plain(item, f.serifItalic)])) return false;
    }
    w.y -= s.gap * 2;
    return true;
  };

  // The template's text.
  let detailsDrawn = false;
  for (const [i, b] of d.blocks.entries()) {
    if (b.kind === 'signature') continue;
    if (b.kind === 'details') { if (!detailsDrawn && !details()) return false; detailsDrawn = true; continue; }
    for (const line of linesOf(b)) {
      const runs = line.map((r) => plain(r.text, runFont(r), r.bold && b.kind === 'paragraph' ? ACCENT : INK));
      if (!(b.kind === 'bullet' ? bullet(runs) : para(runs))) return false;
    }
    if (b.kind === 'paragraph' || d.blocks[i + 1]?.kind !== 'bullet') w.y -= s.gap * 0.6;
  }
  if (!detailsDrawn && !details()) return false;

  // Confirmation, questions and the closing line.
  w.y -= s.gap * 0.6;
  if (!para([plain(`Please confirm your attendance before ${d.confirmation.deadline} by using this link: `), { ...plain(d.confirmation.link), color: LINK, href: d.confirmation.link }])) return false;
  const q = d.questions;
  if (q && (q.email || q.whatsapp)) {
    w.y -= s.gap * 0.6;
    const runs: Runs = [plain('If you have any questions, contact us')];
    if (q.email) runs.push(plain(' at '), { ...plain(q.email), color: LINK, href: `mailto:${q.email}` });
    if (q.whatsapp) runs.push(plain(`${q.email ? ' or' : ''} WhatsApp ${q.person ? `${q.person} at ` : ''}${q.whatsapp}`));
    runs.push(plain('.'));
    if (!para(runs)) return false;
  }
  w.y -= s.gap * 0.6;
  if (!para([plain(d.closing)])) return false;

  return closing(w, f, d.signatory, signature, s, para);
}


/** Warm regards, the signature and the signatory (both letters). */
function closing(w: Writer, f: Fonts, signatory: { name: string; title: string } | null, signature: PDFImage | null, s: Scale,
  para: (runs: Runs, indent?: number, leading?: number) => boolean): boolean {
  const plain = (text: string): Runs[number] => ({ text, font: f.serif, size: s.body, color: INK });
  const sigH = signature ? 46 : 0;
  const sigW = signature ? (signature.width / signature.height) * sigH : 0;
  const closingH = s.leading * 2 + s.gap * 4.5 + sigH + 28 + s.leading * 3;
  w.y -= s.gap * 4.5;
  if (!w.need(closingH)) return false;
  if (!para([plain('Warm regards,')])) return false;
  if (signature) {
    w.y -= sigH + 26;
    w.page.drawImage(signature, { x: MARGIN, y: w.y, width: sigW, height: sigH });
    w.y -= 2;
  } else {
    w.y -= s.gap * 2;
  }
  const sign = signatory
    ? [signatory.name, signatory.title, 'Rwanda Olympiad Foundation, Kigali, Rwanda'].filter(Boolean)
    : ['Rwanda Olympiad Foundation, Kigali, Rwanda'];
  for (const text of sign) if (!para([plain(text)])) return false;
  return true;
}

type LayoutFn = (w: Writer, f: Fonts, logo: PDFImage, signature: PDFImage | null, s: Scale) => boolean;

/** Lay a letter out at the largest scale that fits one page (the smallest may continue on a second page). */
async function render(assets: LetterAssets, meta: { title: string }, layoutFn: LayoutFn, d: HasContact): Promise<Uint8Array> {
  for (const [i, s] of SCALES.entries()) {
    const last = i === SCALES.length - 1;
    const doc = await PDFDocument.create();
    doc.setTitle(meta.title);
    doc.setAuthor('Rwanda Olympiad Foundation');
    doc.setCreator('ROF LMS');
    const f: Fonts = {
      serif: await doc.embedFont(StandardFonts.TimesRoman),
      serifBold: await doc.embedFont(StandardFonts.TimesRomanBold),
      serifItalic: await doc.embedFont(StandardFonts.TimesRomanItalic),
      serifBoldItalic: await doc.embedFont(StandardFonts.TimesRomanBoldItalic),
    };
    const logo = await doc.embedJpg(assets.logoJpeg);
    const signature = assets.signaturePng ? await doc.embedPng(assets.signaturePng) : null;
    const w = new Writer(doc, f, last);
    if (!layoutFn(w, f, logo, signature, s)) continue;
    for (const page of doc.getPages()) footer(page, f, d);
    return doc.save();
  }
  throw new Error('The letter could not be laid out.');
}

export async function campLetterPdf(d: LetterData, assets: LetterAssets, meta: { title: string }): Promise<Uint8Array> {
  return render(assets, meta, (w, f, logo, signature, s) => layout(w, f, d, logo, signature, s), d);
}

// ── The school's letter ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * The letter to a school (owner 2026-12-11): it thanks the school for supporting its students in the Olympiad
 * competitions and lists its students invited to the December camps, each with their Olympiad (Mathematics, Physics or
 * Computing). Same design as the students' letters.
 */
export interface SchoolLetterData {
  date: string;
  /** The subject line. */
  title: string;
  school: { name: string; district: string };
  /** Each student invited (this school's only), in the order to list them. */
  students: { name: string; olympiad: string; camp: string }[];
  /** The camps of these students: where and when. */
  camps: { name: string; dates: string; venue: string; arrival: string; departure: string | null }[];
  deadline: string;
  /** The page where the school's representatives see the letters and the answers. */
  link: string;
  questions?: { email: string | null; whatsapp: string | null; person: string | null };
  signatory: { name: string; title: string } | null;
  contact: LetterData['contact'];
}

function schoolLayout(w: Writer, f: Fonts, d: SchoolLetterData, logo: PDFImage, signature: PDFImage | null, s: Scale): boolean {
  w.y = header(w.page, f, d, logo);
  const plain = (text: string, font = f.serif, color = INK): Runs[number] => ({ text, font, size: s.body, color });
  const para = (runs: Runs, indent = 0, leading = s.leading) => w.rows(wrap(runs, WIDTH - indent), MARGIN + indent, leading);
  const bullet = (runs: Runs): boolean => {
    if (!w.need(s.leading)) return false;
    w.page.drawText('•', { x: MARGIN + 5, y: w.y - s.leading, size: s.body, font: f.serif, color: BULLET });
    return para(runs, 23);
  };
  const n = d.students.length;

  // Date, To, Address.
  w.y -= s.gap * 2;
  const address = [d.school.name, d.school.district].filter(Boolean).join(', ');
  for (const t of [`Date: ${d.date}`, `To: The Head of ${d.school.name}`, `Address: ${address}`]) if (!para([plain(t)], 0, s.leading + 2.6)) return false;

  w.y -= s.gap * 2.8;
  if (!para([plain(`Subject: ${d.title}`, f.serifBold)])) return false;
  w.y -= s.gap * 3;
  w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: PAGE.width - MARGIN, y: w.y }, thickness: 0.9, color: RULE });
  w.y -= s.gap * 1.5;
  if (!para([plain(`Dear Head of ${d.school.name},`, f.serifItalic)])) return false;
  w.y -= s.gap * 1.6;

  // Appreciation.
  if (!para([plain(`On behalf of the Rwanda Olympiad Foundation, we sincerely thank you, the teachers and the whole ${d.school.name} community for supporting your students to take part in this year's Rwanda National Olympiad competitions. Your encouragement and guidance made a real difference, and we are proud of what your students achieved.`)])) return false;
  w.y -= s.gap * 1.2;
  if (!para([
    plain(`We are pleased to inform you that the following ${n === 1 ? 'student' : `${n} students`} of ${d.school.name} performed exceptionally well and ${n === 1 ? 'has' : 'have'} been invited to the `),
    plain('Rwanda Olympiad December Camp', f.serifBold, ACCENT), plain(':'),
  ])) return false;

  // The students: No., name, Olympiad, camp.
  const cols = [{ label: 'No.', w: 30 }, { label: 'Student', w: 190 }, { label: 'Olympiad', w: 90 }, { label: 'Camp', w: WIDTH - 310 }];
  const pad = 5;
  const cellRows = (texts: string[], font: PDFFont) => texts.map((t, i) => wrap([{ text: t, font, size: s.body - 0.5 }], cols[i].w - 2 * pad));
  const rowH = (cells: Word[][][]) => Math.max(...cells.map((c) => Math.max(1, c.length))) * (s.leading - 1) + 6;
  const drawRow = (cells: Word[][][], shade: boolean): boolean => {
    const h = rowH(cells);
    if (!w.need(h)) return false;
    if (shade) w.page.drawRectangle({ x: MARGIN, y: w.y - h, width: WIDTH, height: h, color: SHADE });
    let x = MARGIN;
    const top = w.y;
    for (const [i, c] of cells.entries()) {
      w.y = top - 2;
      w.rows(c, x + pad, s.leading - 1);
      x += cols[i].w;
    }
    w.y = top - h;
    w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: PAGE.width - MARGIN, y: w.y }, thickness: 0.4, color: RULE });
    return true;
  };
  w.y -= s.gap * 1.2;
  w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: PAGE.width - MARGIN, y: w.y }, thickness: 0.6, color: RULE });
  if (!drawRow(cellRows(cols.map((c) => c.label), f.serifBold), true)) return false;
  for (const [i, st] of d.students.entries()) {
    if (!drawRow(cellRows([`${i + 1}.`, st.name, st.olympiad, st.camp], f.serif), false)) return false;
  }

  // Camp details (one line per camp).
  w.y -= s.gap * 2.2;
  if (!para([plain('Camp Details:', f.serifBold)])) return false;
  w.y -= s.gap * 0.6;
  for (const c of d.camps) {
    const parts = [`${c.dates}, at ${c.venue}`, `arrival ${c.arrival}`, c.departure && `departure ${c.departure}`].filter(Boolean).join('; ');
    if (!bullet([plain(`${c.name}: `, f.serifBold), plain(`${parts}.`)])) return false;
  }

  // What we ask of the school.
  w.y -= s.gap * 1.6;
  if (!para([plain(`Each student has received a personal invitation letter and must confirm their attendance and expected arrival in the ROF LMS before ${d.deadline}. We kindly ask you to inform the ${n === 1 ? 'student' : 'students'} and their parents or guardians, and to support ${n === 1 ? 'them' : 'them'} in attending the camp. The Rwanda Olympiad Foundation will provide accommodation, meals, training materials, and full support during the camp.`)])) return false;
  w.y -= s.gap * 0.6;
  if (!para([plain("You can see each student's letter and confirmation at any time: "), { ...plain(d.link), color: LINK, href: d.link }])) return false;
  const q = d.questions;
  if (q && (q.email || q.whatsapp)) {
    w.y -= s.gap * 0.6;
    const runs: Runs = [plain('If you have any questions, contact us')];
    if (q.email) runs.push(plain(' at '), { ...plain(q.email), color: LINK, href: `mailto:${q.email}` });
    if (q.whatsapp) runs.push(plain(`${q.email ? ' or' : ''} WhatsApp ${q.person ? `${q.person} at ` : ''}${q.whatsapp}`));
    runs.push(plain('.'));
    if (!para(runs)) return false;
  }
  w.y -= s.gap * 0.6;
  if (!para([plain('Thank you once again for your continued support of the Rwanda Olympiad.')])) return false;
  return closing(w, f, d.signatory, signature, s, para);
}

export async function schoolLetterPdf(d: SchoolLetterData, assets: LetterAssets, meta: { title: string }): Promise<Uint8Array> {
  return render(assets, meta, (w, f, logo, signature, s) => schoolLayout(w, f, d, logo, signature, s), d);
}
