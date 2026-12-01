/**
 * One PDF per submitted paper version, for the Drive working copy (stage 2): a cover line with the paper's public code
 * (never the student's name — the spreadsheet row says whose it is), the typed answer if any, then every answer page in
 * page order — PDF pages copied as they are, JPEG and PNG photos fitted onto A4. Other image formats (WebP, GIF, HEIC)
 * cannot be embedded by pdf-lib: such a paper is reported as unsupported instead of being copied incompletely.
 * Pure: bytes in, bytes out; the originals are only read.
 */
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export interface PaperPage { pageNumber: number; mimeType: string; data: Buffer }
export interface PaperSource { publicCode: string; versionNumber: number; typedAnswer: string | null; pages: PaperPage[] }

export class UnsupportedPagesError extends Error {
  constructor(readonly formats: string[]) {
    super(`The paper has pages in formats that cannot be combined into a PDF: ${formats.join(', ')}. Open it in the LMS instead.`);
    this.name = 'UnsupportedPagesError';
  }
}

export const SUPPORTED_PAGE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const A4: [number, number] = [595.28, 841.89];
const MARGIN = 36;

/** Text the standard PDF fonts can draw (WinAnsi): other characters become "?". */
export function winAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[^\n -~ -ÿ]/g, '?');
}

/** Wrap text to lines of at most `width` points in `font` at `size`. */
function wrap(text: string, measure: (s: string) => number, width: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const next = line + word;
      if (measure(next) <= width || !line) { line = next; continue; }
      lines.push(line.trimEnd());
      line = word.trimStart();
      while (measure(line) > width && line.length > 1) {   // a very long word: hard break
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > width) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export async function buildPaperPdf(src: PaperSource): Promise<Buffer> {
  const unsupported = [...new Set(src.pages.filter((p) => !SUPPORTED_PAGE_TYPES.has(p.mimeType)).map((p) => p.mimeType))];
  if (unsupported.length) throw new UnsupportedPagesError(unsupported);

  const doc = await PDFDocument.create();
  doc.setTitle(`Paper ${src.publicCode} v${src.versionNumber}`);
  doc.setProducer('ROF LMS');
  doc.setCreator('ROF LMS');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Cover / typed answer pages.
  const size = 10.5, lead = 14;
  const textWidth = A4[0] - 2 * MARGIN;
  const header = `Paper ${src.publicCode} - version ${src.versionNumber} - working copy from the ROF LMS`;
  const body = src.typedAnswer?.trim() ? winAnsi(src.typedAnswer) : '';
  const lines = body ? wrap(body, (s) => font.widthOfTextAtSize(s, size), textWidth) : [];
  let page = doc.addPage(A4);
  let y = A4[1] - MARGIN;
  page.drawText(winAnsi(header), { x: MARGIN, y: y - 12, size: 12, font: bold, color: rgb(0, 0, 0) });
  y -= 36;
  if (lines.length) {
    page.drawText('Typed answer', { x: MARGIN, y, size: 11, font: bold });
    y -= lead * 1.5;
    for (const line of lines) {
      if (y < MARGIN) { page = doc.addPage(A4); y = A4[1] - MARGIN; }
      page.drawText(line, { x: MARGIN, y, size, font });
      y -= lead;
    }
  } else {
    page.drawText(src.pages.length ? `${src.pages.length} answer page(s) follow.` : 'No answer pages were uploaded.', { x: MARGIN, y, size, font });
  }

  // Answer pages in order. Each page's bytes are copied into their own ArrayBuffer first: a small Node Buffer is a view
  // into a shared pool (byteOffset ≠ 0) and pdf-lib reads the underlying ArrayBuffer from offset 0.
  for (const p of [...src.pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const bytes = new Uint8Array(p.data);
    if (p.mimeType === 'application/pdf') {
      const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      const copied = await doc.copyPages(pdf, pdf.getPageIndices());
      for (const c of copied) doc.addPage(c);
      continue;
    }
    const img = p.mimeType === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const pg = doc.addPage(A4);
    const scale = Math.min((A4[0] - 2 * MARGIN) / img.width, (A4[1] - 2 * MARGIN) / img.height, 1);
    const w = img.width * scale, h = img.height * scale;
    pg.drawImage(img, { x: (A4[0] - w) / 2, y: (A4[1] - h) / 2, width: w, height: h });
  }
  return Buffer.from(await doc.save());
}
