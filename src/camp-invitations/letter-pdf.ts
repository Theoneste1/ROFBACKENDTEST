/**
 * The camp invitation letter as a PDF (owner 2026-12-06). The official letterhead page is the background of the first
 * page, embedded as it is (pdf-lib embedPage): the heading is never redrawn, re-typed or changed. The letter text is
 * drawn below the heading, within the heading's own margins; a long letter continues on plain pages.
 */
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

import type { Block, Line } from './camp-invitations.rules.js';

const A4 = { width: 595.28, height: 841.89 };
/** Below the heading (its lowest line ends 107 pt from the top) and within its margins (72 pt … 526 pt). */
const FIRST_PAGE_TOP = 132;
const OTHER_PAGE_TOP = 72;
const LEFT = 72;
const RIGHT = 72;
const BOTTOM = 56;
const SIZE = 10.5;
const LEADING = 14;
const PARAGRAPH_GAP = 5.5;
const BULLET_INDENT = 16;
const BLUE = rgb(0, 0.259, 0.549);   // the ROF blue (#00428C)

export class LetterheadError extends Error {}

/** Check an uploaded letterhead: a readable PDF with exactly one page. */
export async function checkLetterhead(bytes: Uint8Array): Promise<void> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    throw new LetterheadError('This is not a readable PDF file.');
  }
  if (doc.getPageCount() !== 1) throw new LetterheadError('The letterhead must be a PDF with exactly one page.');
}

interface Word { text: string; font: PDFFont; link: boolean; space: boolean }

/** The characters the standard PDF fonts can draw; anything else becomes "?" (a name is never dropped silently). */
function drawable(font: PDFFont, s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    try { font.encodeText(ch); out += ch; } catch { out += '?'; }
  }
  return out;
}

/** The signature as the earlier camp letters drew it: 48 mm wide, 15 mm high, at the left margin. */
const SIGNATURE = { width: 136, height: 42.5, gapBefore: 2, gapAfter: 4 };

export async function letterPdf(letterhead: Uint8Array, blocks: Block[], meta: { title: string }, signaturePng?: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(meta.title);
  doc.setAuthor('Rwanda Olympiad Foundation');
  doc.setCreator('ROF LMS');
  const regular = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);

  const [head] = await doc.embedPdf(letterhead, [0]);
  const first = doc.addPage([head.width || A4.width, head.height || A4.height]);
  first.drawPage(head, { x: 0, y: 0, width: first.getWidth(), height: first.getHeight() });

  let page: PDFPage = first;
  let y = page.getHeight() - FIRST_PAGE_TOP;
  const width = () => page.getWidth() - LEFT - RIGHT;
  const newPage = () => {
    page = doc.addPage([first.getWidth(), first.getHeight()]);
    y = page.getHeight() - OTHER_PAGE_TOP;
  };

  const wordsOf = (line: Line): Word[] => {
    const words: Word[] = [];
    for (const run of line) {
      const font = run.bold ? bold : regular;
      for (const piece of drawable(font, run.text).split(/(\s+)/)) {
        if (!piece) continue;
        if (/^\s+$/.test(piece)) { words.push({ text: ' ', font, link: false, space: true }); continue; }
        words.push({ text: piece, font, link: /^https?:\/\//i.test(piece), space: false });
      }
    }
    return words;
  };

  /** Draw one logical line, wrapped to the width, starting at x = LEFT + indent. */
  const drawLine = (line: Line, indent = 0, bulletMark = false) => {
    const words = wordsOf(line);
    const max = width() - indent;
    let row: Word[] = [];
    let rowWidth = 0;
    let firstRow = true;
    const flushRow = () => {
      while (row.length && row[row.length - 1].space) row.pop();
      if (y - LEADING < BOTTOM) newPage();
      y -= LEADING;
      if (bulletMark && firstRow) page.drawText('•', { x: LEFT + indent - 11, y, size: SIZE, font: regular });
      let x = LEFT + indent;
      for (const w of row) {
        const wWidth = w.font.widthOfTextAtSize(w.text, SIZE);
        if (!w.space) {
          page.drawText(w.text, { x, y, size: SIZE, font: w.font, color: w.link ? BLUE : rgb(0, 0, 0) });
          if (w.link) addLink(page, w.text, x, y, wWidth);
        }
        x += wWidth;
      }
      row = [];
      rowWidth = 0;
      firstRow = false;
    };
    for (const w of words) {
      const wWidth = w.font.widthOfTextAtSize(w.text, SIZE);
      if (w.space && row.length === 0) continue;
      if (!w.space && rowWidth + wWidth > max && row.length) flushRow();
      if (!w.space && wWidth > max) {
        // A word longer than the line (a long link): break it by characters.
        let chunk = '';
        for (const ch of w.text) {
          if (w.font.widthOfTextAtSize(chunk + ch, SIZE) > max && chunk) {
            row.push({ ...w, text: chunk });
            flushRow();
            chunk = '';
          }
          chunk += ch;
        }
        row.push({ ...w, text: chunk });
        rowWidth = w.font.widthOfTextAtSize(chunk, SIZE);
        continue;
      }
      row.push(w);
      rowWidth += wWidth;
    }
    if (row.length || firstRow) flushRow();
  };

  const signature = signaturePng ? await doc.embedPng(signaturePng) : null;

  blocks.forEach((b, i) => {
    if (b.kind === 'signature') {
      if (!signature) return;
      if (y - SIGNATURE.gapBefore - SIGNATURE.height < BOTTOM) newPage();
      y -= SIGNATURE.gapBefore + SIGNATURE.height;
      page.drawImage(signature, { x: LEFT, y, width: SIGNATURE.width, height: SIGNATURE.height });
      y -= SIGNATURE.gapAfter;
      return;
    }
    if (b.kind === 'bullet') drawLine(b.runs, BULLET_INDENT, true);
    else for (const l of b.lines) drawLine(l);
    // A gap after each paragraph, and after the last bullet of a list.
    if (b.kind === 'paragraph' || blocks[i + 1]?.kind !== 'bullet') y -= PARAGRAPH_GAP;
  });

  return doc.save();
}

/** Make a drawn link clickable (a URI annotation over the text). */
function addLink(page: PDFPage, url: string, x: number, y: number, w: number) {
  const ctx = page.doc.context;
  const annot = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [x, y - 2, x + w, y + SIZE],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
  });
  const ref = ctx.register(annot);
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (annots && 'push' in (annots as object)) (annots as unknown as { push: (r: unknown) => void }).push(ref);
  else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
}
