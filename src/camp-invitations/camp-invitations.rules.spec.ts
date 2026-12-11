import { createHash } from 'crypto';
import { PDFDocument } from 'pdf-lib';

import {
  CLOSING, DEFAULT_BODY, DEFAULT_SUBJECT, PLACEHOLDERS, ROF_ADDRESS, arrivalText, blocksToText, fill, fillBlocks, formatLetterDate, isUsableEmail,
  letterTitle, parseBody, placeholdersIn, referenceNumber, responseProblems, subjectCode, subjectName, templateProblems,
} from './camp-invitations.rules.js';
import { DEFAULT_SIGNATURE_PNG_BASE64, DEFAULT_SIGNATURE_SHA256 } from './default-signature.js';
import { campLetterPdf, type LetterData } from './letter-design.js';
import { ROF_LOGO_JPEG_BASE64, ROF_LOGO_SHA256 } from './rof-logo.js';

const values = {
  student_name: 'Jean Claude Niyonsenga', student_first_name: 'Jean Claude', school_name: 'Byimana School of Sciences', school_district: 'Ruhango',
  subject: 'Physics', camp_name: 'Physics December Camp 2026', camp_dates: '20 – 27 December 2026', venue: 'EXCELLA SCHOOL, Kigali',
  reporting_date: 'Sunday, 20 December 2026', reporting_time: '11:00', confirmation_link: 'https://lms.rwandaolympiadfoundation.org/student/camp-confirmation/abc',
  confirmation_deadline: 'Wednesday, 16 December 2026', reference_number: 'ROF/CAMP/2026/PHYS/0001', letter_date: 'Friday, 11 December 2026',
};
const EXACT = { arrivalMode: 'EXACT_TIME' as const, arrivalPeriods: [] as string[] };
const PERIODS = { arrivalMode: 'PERIODS' as const, arrivalPeriods: ['Morning (8:00–12:00)', 'Afternoon (12:00–17:00)'] };

const assets = {
  logoJpeg: new Uint8Array(Buffer.from(ROF_LOGO_JPEG_BASE64, 'base64')),
  signaturePng: new Uint8Array(Buffer.from(DEFAULT_SIGNATURE_PNG_BASE64, 'base64')),
};
const letter = (over: Partial<LetterData> = {}): LetterData => ({
  reference: values.reference_number, date: `Kigali, ${values.letter_date}`, title: letterTitle(values.camp_name),
  student: { name: values.student_name, school: values.school_name, district: values.school_district }, subject: 'Physics',
  greeting: `Dear ${values.student_name},`, blocks: fillBlocks(parseBody(DEFAULT_BODY), values),
  camp: { name: values.camp_name, dates: values.camp_dates, venue: values.venue, arrival: 'Sunday, 20 December 2026, 11:00', arrivalInstructions: 'Come with a parent.', additionalInstructions: 'Bring bedsheets.' },
  confirmation: { deadline: values.confirmation_deadline, link: values.confirmation_link, arrivalNote: 'Tell us your expected arrival.' },
  signatory: { name: 'Obed Nsanzimfura', title: 'Program Manager' }, closing: CLOSING,
  contact: { address: ROF_ADDRESS, email: 'info@rwandaolympiadfoundation.org', phone: '+250 780 850 611', website: 'www.rwandaolympiadfoundation.org' },
  ...over,
});

describe('December Camp letters and rules (owner 2026-12-11)', () => {
  it('the default text and subject use only known placeholders; nothing is required (the design shows the details and the link)', () => {
    expect(templateProblems(DEFAULT_SUBJECT, DEFAULT_BODY)).toEqual({ unknown: [], missing: [], tooLong: false, empty: false });
    expect(placeholdersIn(DEFAULT_SUBJECT)).toEqual(['camp_name']);
    expect(fill(DEFAULT_SUBJECT, values)).toBe('Congratulations! You have been selected for the ROF Physics December Camp 2026');
    expect(Object.keys(PLACEHOLDERS).sort()).toEqual(Object.keys(values).sort());
    // No contact detail is written into the text: the letter's header and footer take them from the settings.
    expect(DEFAULT_BODY).not.toMatch(/@|\+250/);
  });

  it('refuses unknown placeholders, an empty or too long template; an old {{signature}} line is ignored', () => {
    expect(templateProblems('Hi', 'x {{studnet_name}}').unknown).toEqual(['studnet_name']);
    expect(templateProblems(' ', 'x').empty).toBe(true);
    expect(templateProblems('x', 'x'.padEnd(20_001, 'x')).tooLong).toBe(true);
    expect(parseBody('Warm regards,\n{{signature}}\nObed').map((b) => b.kind)).toEqual(['paragraph', 'signature', 'paragraph']);
    expect(blocksToText(parseBody('a\n\n{{signature}}\n\nb'))).toBe('a\n\nb');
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
    expect(parseBody('a ** b')).toEqual([{ kind: 'paragraph', lines: [[{ text: 'a ** b', bold: false }]] }]);
  });

  it('italics and the camp details marker, as on the foundation\'s camp letters', () => {
    expect(parseBody('**{{camp_name}}!** is *specially* designed')).toEqual([{ kind: 'paragraph', lines: [[
      { text: '{{camp_name}}!', bold: true }, { text: ' is ', bold: false }, { text: 'specially', bold: false, italic: true }, { text: ' designed', bold: false },
    ]] }]);
    expect(parseBody('a * b')).toEqual([{ kind: 'paragraph', lines: [[{ text: 'a * b', bold: false }]] }]);
    expect(parseBody('One\n\n{{camp_details}}\n\nTwo').map((b) => b.kind)).toEqual(['paragraph', 'details', 'paragraph']);
    expect(templateProblems('S', 'Body\n{{camp_details}}').unknown).toEqual([]);
    expect(parseBody(DEFAULT_BODY).map((b) => b.kind)).toEqual(['paragraph', 'details', 'paragraph']);
    expect(DEFAULT_BODY).not.toMatch(/\d{2,}/);   // no participant numbers (owner 2026-12-11)
  });

  it('reference numbers, subjects, dates in Kigali time, titles, arrival and e-mail checks', () => {
    expect(referenceNumber('ROF/CAMP', 2026, 'MATHEMATICS', 7)).toBe('ROF/CAMP/2026/MATH/0007');
    expect(referenceNumber('ROF/CAMP/', 2026, 'COMPUTING', 123)).toBe('ROF/CAMP/2026/COMP/0123');
    expect(subjectCode('PHYSICS')).toBe('PHYS');
    expect(subjectName('MATHEMATICS')).toBe('Mathematics');
    expect(formatLetterDate(new Date('2026-12-03T22:30:00Z'))).toBe('Friday, 4 December 2026');   // 00:30 in Kigali
    expect(letterTitle('Physics December Camp 2026')).toBe('Invitation to the Physics December Camp 2026');
    expect(letterTitle('the Olympiad December Camp')).toBe('Invitation to the Olympiad December Camp');
    expect(arrivalText({ reportingDate: '20/12/2026', reportingTime: 'before 11:00', ...EXACT })).toBe('20/12/2026, before 11:00');
    expect(arrivalText({ reportingDate: '20/12/2026', reportingTime: '', ...PERIODS })).toBe('20/12/2026 (arrival periods: Morning (8:00–12:00); Afternoon (12:00–17:00))');
    expect(isUsableEmail('a@b.rw')).toBe(true);
    expect(isUsableEmail('not-an-email')).toBe(false);
    expect(isUsableEmail(null)).toBe(false);
  });

  it("an answer: attending needs the arrival (as the camp asks for it) and the parent's contacts; declining needs a reason", () => {
    expect(responseProblems({ attending: false }, EXACT)).toEqual(['declineReason']);
    expect(responseProblems({ attending: false, declineReason: ' ' }, EXACT)).toEqual(['declineReason']);
    expect(responseProblems({ attending: false, declineReason: 'Family event' }, EXACT)).toEqual([]);
    expect(responseProblems({ attending: true }, EXACT)).toEqual(['arrivalDate', 'arrivalTime', 'guardianName', 'guardianPhone']);
    const parent = { guardianName: 'Marie', guardianPhone: '+250788000000' };
    expect(responseProblems({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '10:30', ...parent }, EXACT)).toEqual([]);
    expect(responseProblems({ attending: true, arrivalDate: '20/12/2026', arrivalTime: '25:00', ...parent }, EXACT)).toEqual(['arrivalDate', 'arrivalTime']);
    // Arrival periods: one of the camp's, never a free time.
    expect(responseProblems({ attending: true, arrivalDate: '2026-12-20', arrivalTime: '10:30', ...parent }, PERIODS)).toEqual(['arrivalPeriod']);
    expect(responseProblems({ attending: true, arrivalDate: '2026-12-20', arrivalPeriod: 'Evening', ...parent }, PERIODS)).toEqual(['arrivalPeriod']);
    expect(responseProblems({ attending: true, arrivalDate: '2026-12-20', arrivalPeriod: 'Morning (8:00–12:00)', ...parent }, PERIODS)).toEqual([]);
  });

  it('the official logo and the signature are the owner-provided images, byte for byte', () => {
    expect(createHash('sha256').update(assets.logoJpeg).digest('hex')).toBe(ROF_LOGO_SHA256);
    expect(createHash('sha256').update(assets.signaturePng).digest('hex')).toBe(DEFAULT_SIGNATURE_SHA256);
  });

  it('the letter: one A4 page with the logo and the signature; a long name and a long text still fit; a very long text continues', async () => {
    const one = await PDFDocument.load(await campLetterPdf(letter(), assets, { title: 'Invitation' }));
    expect(one.getPageCount()).toBe(1);
    expect(one.getTitle()).toBe('Invitation');
    expect([Math.round(one.getPage(0).getWidth()), Math.round(one.getPage(0).getHeight())]).toEqual([595, 842]);
    const bytes = Buffer.from(await campLetterPdf(letter(), assets, { title: 't' }));
    const images = (b: Buffer) => b.toString('latin1').match(/\/Subtype \/Image/g)?.length ?? 0;
    expect(images(bytes)).toBeGreaterThanOrEqual(2);   // the logo, and the signature (with its transparency mask)
    // Without a signatory, no signature is printed.
    const unsigned = Buffer.from(await campLetterPdf(letter({ signatory: null }), { ...assets, signaturePng: null }, { title: 't' }));
    expect(images(unsigned)).toBe(1);   // the logo only
    const longName = 'Uwimana Mukamurenzi Marie-Claire Ingabire Nshimiyimana Uwase Mukeshimana';
    expect((await PDFDocument.load(await campLetterPdf(letter({ student: { name: longName, school: "Groupe Scolaire Officiel de Butare (Indatwa n'Inkesha)", district: 'Huye' } }), assets, { title: 't' }))).getPageCount()).toBe(1);
    // Longer text: smaller type, still one page.
    const extra = 'During the camp you will also meet former Olympians and university lecturers, take part in mock competitions and receive individual feedback on your solutions, so that you leave the camp better prepared for the next stages of the Olympiad.';
    const longer = fillBlocks(parseBody(`${DEFAULT_BODY}\n\n${extra}`), values);
    expect((await PDFDocument.load(await campLetterPdf(letter({ blocks: longer }), assets, { title: 't' }))).getPageCount()).toBe(1);
    // a very long text continues on further pages rather than being cut.
    const huge = fillBlocks(parseBody(Array.from({ length: 12 }, () => DEFAULT_BODY).join('\n\n')), values);
    expect((await PDFDocument.load(await campLetterPdf(letter({ blocks: huge }), assets, { title: 't' }))).getPageCount()).toBeGreaterThan(1);
    // Characters the PDF fonts cannot draw never break the letter.
    expect((await PDFDocument.load(await campLetterPdf(letter({ student: { name: 'Ngabo 🎉 Ž', school: 'X', district: '' } }), assets, { title: 't' }))).getPageCount()).toBe(1);
  });
});
