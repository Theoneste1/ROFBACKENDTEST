/**
 * The parental release form (owner 2026-12-12: "ROF Parental Release Consent 2026.pdf"), attached to every student
 * invitation e-mail: the parent fills it in and signs it, the student uploads it in the LMS. The text is the owner's,
 * word for word; only the camp's name and campsite change ("you may only change the naming"), and the student's name
 * is filled in. One A4 page, drawn with pdf-lib like the invitation letters.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface ConsentFormData {
  /** The student's full name, printed on the "Student Name" line. */
  studentName: string;
  /** The camp's name as the letters show it, e.g. "December Camp 2026". */
  campName: string;
  /** The camper's subject (Mathematics, Physics or Computing), when known. */
  subject?: string | null;
  /** The campsite, e.g. "EXCELLA SCHOOL, Kigali". */
  venue: string;
}

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 64;
const INK = rgb(0, 0, 0);
const FILLED = rgb(0.0, 0.26, 0.55);   // the student's name, in the logo blue

/** "the Rwanda Olympiad Foundation December Camp 2026 (Physics)" — never "Rwanda Olympiad Foundation" twice. */
export function campLabel(d: Pick<ConsentFormData, 'campName' | 'subject'>): string {
  const name = d.campName.replace(/\s+/g, ' ').trim();
  const base = /^(the\s+)?rwanda olympiad/i.test(name) ? name.replace(/^the\s+/i, '') : `Rwanda Olympiad Foundation ${name}`;
  const subject = d.subject?.trim();
  return subject && !base.toLowerCase().includes(subject.toLowerCase()) ? `${base} (${subject})` : base;
}

/** The form's numbered clauses (the owner's text; only the camp's name and campsite filled in). */
export function consentClauses(d: ConsentFormData): { text: string; items?: string[] }[] {
  const venue = d.venue.replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
  return [
    { text: `I agree to allow Rwanda Olympiad Foundation (ROF) to be temporarily in charge of my child while they attend the ${campLabel(d)}. The campsite is ${venue}.` },
    { text: "I am responsible for my child's drop and pick up at the designed campsite." },
    { text: 'I agree to enable Rwanda Olympiad Foundation (ROF) to take my child to medical facilities in case of concerns.' },
    {
      text: 'I agree that Rwanda Olympiad Foundation (ROF) may collect, refer to, and use video recordings and photographs of my child publicly in connection with the work and mission of ROF. I provide ROF the consent to collect and use:',
      items: [
        'Interviews, videos, and photographs of my child, including recordings of their voices;',
        "Me and my child's first and last name; My location (village/town, district and country)",
        'Quotes from interviews, videos, and recordings of me and my child',
      ],
    },
  ];
}

/** The lines a parent fills in (the student's name is already written on the first). */
export const CONSENT_FIELDS = [
  'Student Name:', "Parent's Name:", "Parent's Phone Number:", 'Other Phone Number in case the first is not available:',
  "Parent's Email Address:", 'Medical Conditions or Medication taken by child:', 'Insurance Provider:',
] as const;

/** Standard fonts only draw WinAnsi characters: anything else (rare letters, emoji) becomes a close or neutral one. */
function safe(text: string, font: PDFFont): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    try { font.encodeText(ch); out += ch; } catch {
      const plain = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      try { font.encodeText(plain); out += plain; } catch { out += '?'; }
    }
  }
  return out;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

/** The form as a one-page PDF. */
export async function consentFormPdf(d: ConsentFormData, assets: { logoJpeg: Uint8Array }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Parental Release Form - ${d.studentName}`.slice(0, 200));
  doc.setAuthor('Rwanda Olympiad Foundation');
  const page: PDFPage = doc.addPage(A4);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await doc.embedJpg(assets.logoJpeg);
  const right = A4[0] - MARGIN;
  const size = 10.5;
  let y = A4[1] - 48;

  const logoH = 58;
  const logoW = (logo.width / logo.height) * logoH;
  page.drawImage(logo, { x: MARGIN - 4, y: y - logoH, width: logoW, height: logoH });
  y -= logoH + 34;

  page.drawText('Parental Release Form', { x: MARGIN, y, size: 11.5, font: bold, color: INK });
  y -= 30;

  // The lines to fill in: the label, then a rule to the right margin (the student's name written on the first).
  for (const [i, label] of CONSENT_FIELDS.entries()) {
    page.drawText(label, { x: MARGIN, y, size, font, color: INK });
    const x0 = MARGIN + font.widthOfTextAtSize(label, size) + 2;
    page.drawLine({ start: { x: x0, y: y - 2 }, end: { x: right, y: y - 2 }, thickness: 0.6, color: INK });
    if (i === 0) {
      const name = safe(d.studentName.replace(/\s+/g, ' ').trim(), bold);
      let s = size;
      while (s > 7 && bold.widthOfTextAtSize(name, s) > right - x0 - 8) s -= 0.5;
      page.drawText(name, { x: x0 + 6, y: y + 1, size: s, font: bold, color: FILLED });
    }
    y -= 27;
  }
  y -= 12;

  // The numbered clauses (and the lettered items of the fourth).
  const numX = MARGIN + 22;
  const textX = MARGIN + 40;
  const lead = 14.5;
  for (const [i, c] of consentClauses(d).entries()) {
    page.drawText(`${i + 1}.`, { x: numX, y, size, font, color: INK });
    for (const line of wrap(safe(c.text, font), font, size, right - textX)) {
      page.drawText(line, { x: textX, y, size, font, color: INK });
      y -= lead;
    }
    y -= 8;
    for (const [j, item] of (c.items ?? []).entries()) {
      const itemX = textX + 40;
      page.drawText(`${String.fromCharCode(97 + j)}.`, { x: textX + 22, y, size, font, color: INK });
      for (const line of wrap(safe(item, font), font, size, right - itemX)) {
        page.drawText(line, { x: itemX, y, size, font, color: INK });
        y -= lead;
      }
      y -= 8;
    }
  }
  y -= 22;

  for (const [label, end] of [["Parent's Signature:", right], ['Date:', MARGIN + 220]] as const) {
    page.drawText(label, { x: MARGIN, y, size, font, color: INK });
    page.drawLine({ start: { x: MARGIN + font.widthOfTextAtSize(label, size) + 2, y: y - 2 }, end: { x: end, y: y - 2 }, thickness: 0.6, color: INK });
    y -= 34;
  }
  return doc.save();
}

/** "Parental_Release_Form_<Student>.pdf". */
export function consentFileName(studentName: string): string {
  const name = studentName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 100);
  return `Parental_Release_Form${name ? `_${name}` : ''}.pdf`;
}
