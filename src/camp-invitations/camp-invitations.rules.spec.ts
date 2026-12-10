import { createHash } from 'crypto';
import { PDFDocument } from 'pdf-lib';

import {
  CONTACT, DEFAULT_BODY, DEFAULT_SUBJECT, PLACEHOLDERS, ROF_WEBSITE, blocksToText, fill, fillBlocks, formatLetterDate, hashToken, isTokenShape,
  isUsableEmail, newToken, parseBody, placeholdersIn, referenceNumber, responseProblems, subjectCode, subjectName, templateProblems,
} from './camp-invitations.rules.js';
import { DEFAULT_LETTERHEAD_PDF_BASE64, DEFAULT_LETTERHEAD_SHA256 } from './default-letterhead.js';
import { checkLetterhead, letterPdf } from './letter-pdf.js';
import { DEFAULT_SIGNATURE_PNG_BASE64, DEFAULT_SIGNATURE_SHA256 } from './default-signature.js';

const values = {
  student_name: 'Aline Uwase', student_first_name: 'Aline', school_name: 'GS Kigali', subject: 'Mathematics', teacher_name: 'Jean Habimana',
  camp_name: 'Mathematics Olympiad Camp 2026', camp_dates: '8–20 December 2026', venue: 'Kigali', reporting_date: 'Monday, 7 December 2026',
  reporting_time: '14:00', confirmation_link: 'https://lms.rwandaolympiadfoundation.org/camp/confirm#token=abc', confirmation_deadline: 'Friday, 4 December 2026',
  reference_number: 'ROF/CAMP/2026/MATH/0001', letter_date: 'Sunday, 6 December 2026',
};

describe('Camp invitation rules (owner 2026-12-06)', () => {
  it('the default template uses only known placeholders, has the confirmation link and the subject, and the owner\'s contact', () => {
    expect(templateProblems(DEFAULT_SUBJECT, DEFAULT_BODY)).toEqual({ unknown: [], missing: [], tooLong: false, empty: false });
    for (const p of ['student_name', 'school_name', 'subject', 'teacher_name', 'camp_name', 'camp_dates', 'venue', 'reporting_date', 'reporting_time', 'confirmation_link', 'confirmation_deadline']) {
      expect(placeholdersIn(DEFAULT_BODY + DEFAULT_SUBJECT)).toContain(p);
    }
    expect(DEFAULT_BODY).toContain('Theoneste Nsanzabarinda');
    expect(DEFAULT_BODY).toContain(CONTACT.email);
    expect(CONTACT.email).toBe('theoneste.sanzabarinda@aims.ac.rw');   // the owner confirmed this spelling
    expect(DEFAULT_BODY).toContain('+250 780 850 611');
    expect(DEFAULT_BODY).toContain(ROF_WEBSITE);
    expect(Object.keys(PLACEHOLDERS)).toEqual(expect.arrayContaining(Object.keys(values)));
  });

  it('refuses unknown placeholders, a template without the link or the subject, empty or too long', () => {
    expect(templateProblems('Hi {{subject}}', 'x {{confirmation_link}} {{studnet_name}}').unknown).toEqual(['studnet_name']);
    expect(templateProblems('Hi', 'no link').missing).toEqual(['subject: {{subject}}', 'body: {{confirmation_link}}']);
    expect(templateProblems(' ', '{{confirmation_link}}').empty).toBe(true);
    expect(templateProblems('{{subject}}', '{{confirmation_link}}'.padEnd(20_001, 'x')).tooLong).toBe(true);
  });

  it('the subject follows the Olympiad field', () => {
    expect(fill(DEFAULT_SUBJECT, { subject: 'Physics' })).toBe('Congratulations! You have been selected for the Physics Olympiad Camp');
    expect(fill(DEFAULT_SUBJECT, { subject: 'Computing' })).toContain('Computing Olympiad Camp');
    expect(subjectName('MATHEMATICS')).toBe('Mathematics');
    expect(subjectName('Computing')).toBe('Computing');
  });

  it('parses paragraphs, bullets and bold BEFORE putting values in: a value can never change the formatting', () => {
    const blocks = parseBody('**Title**\nLine two\n\n- one\n- two **bold**\n\nDear {{student_name}},');
    expect(blocks).toEqual([
      { kind: 'paragraph', lines: [[{ text: 'Title', bold: true }], [{ text: 'Line two', bold: false }]] },
      { kind: 'bullet', runs: [{ text: 'one', bold: false }] },
      { kind: 'bullet', runs: [{ text: 'two ', bold: false }, { text: 'bold', bold: true }] },
      { kind: 'paragraph', lines: [[{ text: 'Dear {{student_name}},', bold: false }]] },
    ]);
    const filled = fillBlocks(blocks, { student_name: '**Not bold**\n- not a bullet' });
    expect(filled[3]).toEqual({ kind: 'paragraph', lines: [[{ text: 'Dear **Not bold** - not a bullet,', bold: false }]] });
    expect(blocksToText(fillBlocks(parseBody(DEFAULT_BODY), values))).toContain('• Venue: Kigali');
    expect(blocksToText(fillBlocks(parseBody(DEFAULT_BODY), values))).not.toContain('**');
    // An unbalanced "**" is not formatting.
    expect(parseBody('a ** b')).toEqual([{ kind: 'paragraph', lines: [[{ text: 'a ** b', bold: false }]] }]);
  });

  it('reference numbers, dates in Kigali time, link codes and e-mail checks', () => {
    expect(referenceNumber('ROF/CAMP', 2026, 'MATHEMATICS', 7)).toBe('ROF/CAMP/2026/MATH/0007');
    expect(referenceNumber('ROF/CAMP/', 2026, 'COMPUTING', 123)).toBe('ROF/CAMP/2026/COMP/0123');
    expect(subjectCode('PHYSICS')).toBe('PHYS');
    expect(formatLetterDate(new Date('2026-12-03T22:30:00Z'))).toBe('Friday, 4 December 2026');   // 00:30 in Kigali
    const t = newToken();
    expect(isTokenShape(t.token)).toBe(true);
    expect(t.hash).toBe(createHash('sha256').update(t.token).digest('hex'));
    expect(hashToken(t.token)).toBe(t.hash);
    expect(isTokenShape('short')).toBe(false);
    expect(isTokenShape(`${t.token}'--`)).toBe(false);
    expect(isUsableEmail('a@b.rw')).toBe(true);
    expect(isUsableEmail('not-an-email')).toBe(false);
    expect(isUsableEmail(null)).toBe(false);
  });

  it('an answer: attending needs the arrival date and time and a phone; declining needs nothing', () => {
    expect(responseProblems({ attending: false })).toEqual([]);
    // Attending: the arrival, and the parent's or guardian's name and phone (owner 2026-12-10); the student's own phone is optional.
    expect(responseProblems({ attending: true })).toEqual(['arrivalDate', 'arrivalTime', 'guardianName', 'guardianPhone']);
    expect(responseProblems({ attending: true, arrivalDate: '2026-12-07', arrivalTime: '14:30', guardianName: 'Marie', guardianPhone: '+250788000000' })).toEqual([]);
    expect(responseProblems({ attending: true, arrivalDate: '2026-12-07', arrivalTime: '14:30', contactPhone: '+250788000000' })).toEqual(['guardianName', 'guardianPhone']);
    expect(responseProblems({ attending: true, arrivalDate: '07/12/2026', arrivalTime: '25:00', guardianName: ' ', guardianPhone: '0788' })).toEqual(['arrivalDate', 'arrivalTime', 'guardianName']);
  });
});

describe('The letter PDF (owner 2026-12-06): the official letterhead exactly as provided', () => {
  const letterhead = new Uint8Array(Buffer.from(DEFAULT_LETTERHEAD_PDF_BASE64, 'base64'));

  it('the built-in letterhead is the owner\'s file, byte for byte (one A4 page)', async () => {
    expect(createHash('sha256').update(letterhead).digest('hex')).toBe(DEFAULT_LETTERHEAD_SHA256);
    expect(DEFAULT_LETTERHEAD_SHA256.startsWith('090ccb3bdb1d51d4')).toBe(true);
    await expect(checkLetterhead(letterhead)).resolves.toBeUndefined();
    const doc = await PDFDocument.load(letterhead);
    expect(doc.getPageCount()).toBe(1);
  });

  it('draws the letter on the letterhead page; a long letter continues on further pages', async () => {
    const pdf = await letterPdf(letterhead, fillBlocks(parseBody(DEFAULT_BODY), values), { title: 'Camp invitation' });
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(doc.getTitle()).toBe('Camp invitation');
    const [w, h] = [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()];
    expect([Math.round(w), Math.round(h)]).toEqual([596, 842]);   // the letterhead's own page size
    const long = await letterPdf(letterhead, fillBlocks(parseBody(Array.from({ length: 80 }, (_, i) => `Paragraph ${i} {{student_name}}`).join('\n\n')), values), { title: 'Long' });
    expect((await PDFDocument.load(long)).getPageCount()).toBeGreaterThan(1);
  });

  it('a name with characters the PDF fonts cannot draw still produces a letter', async () => {
    const pdf = await letterPdf(letterhead, fillBlocks(parseBody('Dear {{student_name}}'), { student_name: 'Ngabo 🎉 Ž' }), { title: 't' });
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  });

  it('the signature (owner 2026-12-10): a line with only {{signature}} draws the image in the PDF and is left out of the e-mail text', async () => {
    const png = new Uint8Array(Buffer.from(DEFAULT_SIGNATURE_PNG_BASE64, 'base64'));
    expect(createHash('sha256').update(png).digest('hex')).toBe(DEFAULT_SIGNATURE_SHA256);
    const body = ['Warm regards,', '', '{{signature}}', '', 'Obed Nsanzimfura', 'Program Manager'].join('\n');
    expect(templateProblems('{{subject}}', `${body}\n{{confirmation_link}}`).unknown).toEqual([]);
    const blocks = parseBody(body);
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'signature', 'paragraph']);
    expect(parseBody('  **{{ signature }}**  ')).toEqual([{ kind: 'signature' }]);
    // Inside a sentence it is not the image: it is simply left out.
    expect(fill('Signed: {{signature}}.', { ...values, signature: '' })).toBe('Signed: .');
    expect(blocksToText(fillBlocks(blocks, values))).toBe('Warm regards,\n\nObed Nsanzimfura\nProgram Manager');
    const withImage = Buffer.from(await letterPdf(letterhead, fillBlocks(blocks, values), { title: 't' }, png));
    const without = Buffer.from(await letterPdf(letterhead, fillBlocks(blocks, values), { title: 't' }));
    expect(withImage.toString('latin1')).toContain('/Subtype /Image');
    expect(withImage.length).toBeGreaterThan(without.length + 10_000);
    // At the bottom of a full page, the signature moves to the next page instead of crossing the margin.
    const lines = Array.from({ length: 45 }, (_, i) => `Line ${i}`).join('\n');
    expect((await PDFDocument.load(await letterPdf(letterhead, parseBody(lines), { title: 't' }, png))).getPageCount()).toBe(1);
    const full = parseBody(`${lines}\n\n{{signature}}`);
    expect((await PDFDocument.load(await letterPdf(letterhead, full, { title: 't' }, png))).getPageCount()).toBe(2);
  });

  it('refuses a replacement that is not a one-page PDF', async () => {
    await expect(checkLetterhead(new Uint8Array(Buffer.from('not a pdf')))).rejects.toThrow('not a readable PDF');
    const two = await PDFDocument.create();
    two.addPage(); two.addPage();
    await expect(checkLetterhead(await two.save())).rejects.toThrow('exactly one page');
  });
});
