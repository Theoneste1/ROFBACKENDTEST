/**
 * The official camp invitation letter (owner 2026-12-11: "exceptionally professional, elegant, polished"), one A4 page
 * per student, drawn with pdf-lib:
 *
 *   brand bar · the official ROF logo and the foundation's contacts · reference and date ·
 *   "OFFICIAL INVITATION TO THE <CAMP>" · the student's name, prominent · subject and school ·
 *   the letter text (the editable template) · the camp details card · the attendance confirmation box ·
 *   closing, signature and signatory · footer with the foundation's contacts · brand bar.
 *
 * Everything shown comes from the data given (camp configuration, the student, the foundation's settings): nothing is
 * invented here. The layout fits one page: it tries a few type sizes, largest first, and only when even the smallest
 * does not fit (a very long letter) does it continue on a second page. Long names shrink, then wrap.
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

// ── Brand ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const NAVY = rgb(0x00 / 255, 0x2e / 255, 0x6b / 255);       // ROF deep blue
const BLUE = rgb(0x11 / 255, 0x4b / 255, 0x9f / 255);       // ROF blue (the logo's)
const TINT = rgb(0xf0 / 255, 0xf3 / 255, 0xff / 255);       // ROF light blue
const LINE = rgb(0xc9 / 255, 0xd5 / 255, 0xee / 255);
const INK = rgb(0.13, 0.15, 0.2);
const MUTED = rgb(0.38, 0.42, 0.5);

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const WIDTH = PAGE.width - 2 * MARGIN;
const FOOTER_TOP = 62;   // the footer block occupies the bottom of the page up to here

interface Fonts { serif: PDFFont; serifBold: PDFFont; serifItalic: PDFFont; sans: PDFFont; sansBold: PDFFont }
interface Scale { body: number; leading: number; gap: number; name: number }

/** Largest first; the last one may continue on a second page. */
const SCALES: Scale[] = [
  { body: 10.5, leading: 14.6, gap: 7, name: 21 },
  { body: 10, leading: 13.8, gap: 6, name: 20 },
  { body: 9.5, leading: 13, gap: 5, name: 19 },
  { body: 9, leading: 12.2, gap: 4, name: 18 },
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

/** Spaced capitals for small labels ("C A M P  D E T A I L S" look), drawn character by character. */
function drawTracked(page: PDFPage, text: string, x: number, y: number, font: PDFFont, size: number, color: ReturnType<typeof rgb>, tracking: number, align: 'left' | 'center' = 'left') {
  const chars = [...drawable(font, text)];
  const width = chars.reduce((s, c) => s + textWidth(font, c, size), 0) + tracking * Math.max(0, chars.length - 1);
  let cx = align === 'center' ? x - width / 2 : x;
  for (const c of chars) {
    page.drawText(c, { x: cx, y, size, font, color });
    cx += textWidth(font, c, size) + tracking;
  }
  return width;
}

class Writer {
  page: PDFPage;
  y: number;
  pages = 1;

  constructor(private readonly doc: PDFDocument, private readonly f: Fonts, private readonly data: LetterData, private readonly allowNewPage: boolean) {
    this.page = doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height;
  }

  /** Space left above the footer. */
  room() { return this.y - FOOTER_TOP - 8; }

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
          this.page.drawText(w.text, { x: cx, y: this.y, size: w.size, font: w.font, color: w.link ? BLUE : w.color });
          if (w.link) addLink(this.page, w.href ?? w.text, cx, this.y, ww, w.size);
        }
        cx += ww;
      }
    }
    return true;
  }
}

/** Draw the header (brand bar, logo, the foundation's name and contacts) and return the y below it. */
function header(page: PDFPage, f: Fonts, d: LetterData, logo: PDFImage): number {
  page.drawRectangle({ x: 0, y: PAGE.height - 6, width: PAGE.width, height: 6, color: BLUE });
  const logoH = 50;
  const logoW = (logo.width / logo.height) * logoH;
  const top = PAGE.height - 28;
  page.drawImage(logo, { x: MARGIN - 6, y: top - logoH, width: logoW, height: logoH });
  // As on the foundation's letters: its name, the address, then the e-mail, WhatsApp and website, right-aligned.
  const lines: [string, PDFFont][] = [['Rwanda Olympiad Foundation', f.sansBold]];
  for (const part of d.contact.address?.split(' · ') ?? []) lines.push([part, f.sans]);
  if (d.contact.email) lines.push([`Email: ${d.contact.email}`, f.sans]);
  if (d.contact.phone) lines.push([`WhatsApp: ${d.contact.phone}`, f.sans]);
  if (d.contact.website) lines.push([`Website: ${d.contact.website}`, f.sans]);
  let ly = top - 8;
  for (const [l, font] of lines) {
    for (const row of wrap([{ text: l, font, size: 7.8, color: font === f.sansBold ? NAVY : MUTED }], 230)) {
      let cx = PAGE.width - MARGIN - rowWidth(row);
      for (const word of row) {
        page.drawText(word.text, { x: cx, y: ly, size: 7.8, font: word.font, color: word.color });
        cx += textWidth(word.font, word.text, 7.8);
      }
      ly -= 10.2;
    }
  }
  const bottom = Math.min(top - logoH, ly + 4) - 10;
  page.drawLine({ start: { x: MARGIN, y: bottom }, end: { x: PAGE.width - MARGIN, y: bottom }, thickness: 0.8, color: LINE });
  return bottom;
}

/** Footer: a rule, the foundation's name and contacts, and the brand bar. Drawn on every page. */
function footer(page: PDFPage, f: Fonts, d: LetterData) {
  page.drawLine({ start: { x: MARGIN, y: FOOTER_TOP - 8 }, end: { x: PAGE.width - MARGIN, y: FOOTER_TOP - 8 }, thickness: 0.6, color: LINE });
  const name = 'Rwanda Olympiad Foundation';
  page.drawText(name, { x: (PAGE.width - textWidth(f.sansBold, name, 8)) / 2, y: FOOTER_TOP - 22, size: 8, font: f.sansBold, color: NAVY });
  const parts = [d.contact.address, d.contact.website, d.contact.email, d.contact.phone].filter((x): x is string => !!x).join('  ·  ');
  let y = FOOTER_TOP - 33;
  for (const row of wrap([{ text: parts, font: f.sans, size: 7.2, color: MUTED }], WIDTH)) {
    let cx = (PAGE.width - rowWidth(row)) / 2;
    for (const w of row) { page.drawText(w.text, { x: cx, y, size: 7.2, font: f.sans, color: MUTED }); cx += textWidth(f.sans, w.text, 7.2); }
    y -= 9;
  }
  page.drawRectangle({ x: 0, y: 0, width: PAGE.width, height: 6, color: BLUE });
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
  const para = (runs: Runs, indent = 0) => w.rows(wrap(runs, WIDTH - indent), MARGIN + indent, s.leading);
  const plain = (text: string, font = f.serif, color = INK) => ({ text, font, size: s.body, color });

  // The address block (as on the foundation's letters): date, reference, the student, the school, the copy to its head.
  w.y -= s.gap + 6;
  const school = [d.student.school, d.student.district].filter(Boolean).join(', ');
  const block: Runs[] = [
    [plain('Date: '), plain(d.date.replace(/^Kigali,\s*/, ''))],
    [plain('Ref: '), plain(d.reference)],
    [plain('To: '), plain(d.student.name, f.serifBold, NAVY)],
    [plain('Address: '), plain(school || '—')],
  ];
  if (d.student.school) block.push([plain('Cc: '), plain(`Head of ${d.student.school}`)]);
  for (const runs of block) if (!para(runs)) return false;

  // The subject line, followed by a rule.
  w.y -= s.gap + 4;
  if (!w.rows(wrap([{ text: `Subject: ${d.title}`, font: f.serifBold, size: s.body + 0.5, color: INK }], WIDTH), MARGIN, s.leading)) return false;
  w.y -= 7;
  w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: PAGE.width - MARGIN, y: w.y }, thickness: 0.8, color: LINE });

  // Greeting and the template's text.
  w.y -= s.gap;
  if (!para([plain(d.greeting, f.serifItalic)])) return false;
  w.y -= s.gap * 0.6;
  for (const [i, b] of d.blocks.entries()) {
    if (b.kind === 'signature') continue;
    const indent = b.kind === 'bullet' ? 14 : 0;
    for (const [li, line] of linesOf(b).entries()) {
      const rows = wrap(line.map((r) => ({ text: r.text, font: r.bold ? f.serifBold : f.serif, size: s.body })), WIDTH - indent);
      if (b.kind === 'bullet' && li === 0 && rows.length) {
        if (!w.need(s.leading)) return false;
        w.page.drawText('•', { x: MARGIN + 3, y: w.y - s.leading, size: s.body, font: f.serif, color: BLUE });
      }
      if (!w.rows(rows, MARGIN + indent, s.leading)) return false;
    }
    if (b.kind === 'paragraph' || d.blocks[i + 1]?.kind !== 'bullet') w.y -= s.gap * 0.7;
  }

  // Camp details card.
  const details: [string, string][] = [
    ['Camp', d.camp.name],
    ['Subject', d.subject],
    ['Venue', d.camp.venue],
    ['Dates', d.camp.dates],
    ['Arrival', d.camp.arrival],
  ];
  if (d.camp.departure) details.push(['Departure', d.camp.departure]);
  if (d.camp.arrivalInstructions) details.push(['Arrival instructions', d.camp.arrivalInstructions]);
  if (d.camp.additionalInstructions) details.push(['Other instructions', d.camp.additionalInstructions]);
  const labelW = 108;
  const pad = 14;
  const valueW = WIDTH - 2 * pad - labelW;
  const detailRows = details.map(([k, v]) => ({ k, rows: v.split(/\r?\n/).flatMap((p) => wrap([{ text: p, font: f.serif, size: s.body }], valueW)) }));
  const cardH = 24 + detailRows.reduce((h, r) => h + Math.max(1, r.rows.length) * s.leading + 2, 0) + 8;
  w.y -= s.gap * 0.9;
  if (!w.need(cardH)) return false;
  const cardTop = w.y;
  w.page.drawRectangle({ x: MARGIN, y: cardTop - cardH, width: WIDTH, height: cardH, color: TINT });
  w.page.drawRectangle({ x: MARGIN, y: cardTop - cardH, width: 3, height: cardH, color: BLUE });
  drawTracked(w.page, 'CAMP DETAILS', MARGIN + pad, cardTop - 16, f.sansBold, 7.8, BLUE, 1.4);
  w.y = cardTop - 22;
  for (const r of detailRows) {
    w.page.drawText(drawable(f.sansBold, r.k), { x: MARGIN + pad, y: w.y - s.leading + 1, size: 8.2, font: f.sansBold, color: NAVY });
    if (!w.rows(r.rows, MARGIN + pad + labelW, s.leading)) return false;
    w.y -= 2;
  }
  w.y = cardTop - cardH;

  // What to bring.
  const bring = (d.camp.whatToBring ?? []).filter((x) => x.trim());
  if (bring.length) {
    w.y -= s.gap + 2;
    if (!para([plain('What to Bring:', f.serifBold, NAVY)])) return false;
    for (const item of bring) {
      if (!w.need(s.leading)) return false;
      w.page.drawText('•', { x: MARGIN + 3, y: w.y - s.leading, size: s.body, font: f.serif, color: BLUE });
      if (!para([plain(item)], 14)) return false;
    }
  }

  // Attendance confirmation box: the deadline, what to give, and where (the student's own link, in words).
  const boxPad = 12;
  const site = d.confirmation.site ?? 'the ROF LMS';
  const confirmRows = [
    ...wrap([{ text: `Please confirm your attendance by ${d.confirmation.deadline}.`, font: f.serifBold, size: s.body, color: NAVY }], WIDTH - 2 * boxPad),
    ...wrap([{ text: d.confirmation.arrivalNote, font: f.serif, size: s.body }], WIDTH - 2 * boxPad),
    ...wrap([
      { text: `Sign in to ${site} and open Camp invitations, or use your personal link: `, font: f.serif, size: s.body },
      { text: 'Open my invitation', font: f.serifBold, size: s.body, href: d.confirmation.link },
    ], WIDTH - 2 * boxPad),
  ];
  const boxH = 22 + confirmRows.length * s.leading + 8;
  w.y -= s.gap + 4;
  if (!w.need(boxH)) return false;
  const boxTop = w.y;
  w.page.drawRectangle({ x: MARGIN, y: boxTop - boxH, width: WIDTH, height: boxH, borderColor: BLUE, borderWidth: 0.9, color: rgb(1, 1, 1) });
  drawTracked(w.page, 'ATTENDANCE CONFIRMATION', MARGIN + boxPad, boxTop - 15, f.sansBold, 7.8, BLUE, 1.4);
  w.y = boxTop - 19;
  if (!w.rows(confirmRows, MARGIN + boxPad, s.leading)) return false;
  w.y = boxTop - boxH;

  // Questions (as on the foundation's letters).
  const q = d.questions;
  if (q && (q.email || q.whatsapp)) {
    w.y -= s.gap + 2;
    const runs: Runs = [plain('If you have any questions, contact us')];
    if (q.email) runs.push(plain(` at ${q.email}`));
    if (q.whatsapp) runs.push(plain(`${q.email ? ' or' : ''} WhatsApp ${q.person ? `${q.person} at ` : ''}${q.whatsapp}`));
    runs.push(plain('.'));
    if (!para(runs)) return false;
  }

  // Closing, signature and signatory.
  const sigH = signature ? 40 : 0;
  const sigW = signature ? (signature.width / signature.height) * sigH : 0;
  const closingH = s.leading * 3 + sigH + (d.signatory ? s.leading * 3 : s.leading);
  w.y -= s.gap * 0.6;
  if (!w.need(closingH)) return false;
  if (!para([plain(d.closing)])) return false;
  w.y -= s.gap * 0.6;
  if (!para([plain('Warm regards,')])) return false;
  if (signature) {
    w.y -= sigH + 2;
    w.page.drawImage(signature, { x: MARGIN - 4, y: w.y, width: sigW, height: sigH });
  }
  const sign: [string, PDFFont, ReturnType<typeof rgb>][] = d.signatory
    ? [[d.signatory.name, f.serifBold, NAVY], [d.signatory.title, f.serif, INK], ['Rwanda Olympiad Foundation, Kigali, Rwanda', f.serif, MUTED]]
    : [['Rwanda Olympiad Foundation, Kigali, Rwanda', f.serifBold, NAVY]];
  for (const [text, font, color] of sign) {
    if (!w.rows(wrap([{ text, font, size: s.body, color }], WIDTH), MARGIN, s.leading)) return false;
  }
  return true;
}

export async function campLetterPdf(d: LetterData, assets: LetterAssets, meta: { title: string }): Promise<Uint8Array> {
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
      sans: await doc.embedFont(StandardFonts.Helvetica),
      sansBold: await doc.embedFont(StandardFonts.HelveticaBold),
    };
    const logo = await doc.embedJpg(assets.logoJpeg);
    const signature = assets.signaturePng ? await doc.embedPng(assets.signaturePng) : null;
    const w = new Writer(doc, f, d, last);
    if (!layout(w, f, d, logo, signature, s)) continue;
    for (const page of doc.getPages()) footer(page, f, d);
    return doc.save();
  }
  throw new Error('The letter could not be laid out.');
}
