/**
 * The final letter safeguards (owner 2026-12-11): Obed Nsanzimfura's signature only under his own name; ordinary and
 * unusually long letters on one page, never truncated; school letters across pages; letters split over e-mails of at
 * most 30; the fingerprint that recognises an accidentally repeated notice.
 */
import 'reflect-metadata';
import { PDFDocument, PDFName } from 'pdf-lib';

import { CampLettersService, MAX_ATTACHED_LETTERS, letterFileName } from './camp-letters.service.js';
import { letterParts } from './camp-mailer.service.js';
import { noticeFingerprint } from './camp-notices.service.js';
import { SIGNATURE_OWNER, signatureAllowed } from './default-signature.js';

const settings = { get: async (k: string) => (k === 'platform.supportEmail' ? 'info@rwandaolympiadfoundation.org' : '0780850611') };
const config = { get: () => 'https://lms.rwandaolympiadfoundation.org' };
const prisma = { campInvitationTemplate: { findUnique: async () => null } };
const letters = new CampLettersService(prisma as never, {} as never, settings as never, config as never);

const camp = (over: object = {}) => ({
  id: 'c1', campName: 'Physics December Camp 2026', year: 2026, campDates: '20 – 27 December 2026', venue: 'EXCELLA SCHOOL, Kigali',
  reportingDate: '20/12/2026', reportingTime: 'before 11:00 AM (Kigali time)', arrivalMode: 'EXACT_TIME' as const, arrivalPeriods: [] as string[],
  departure: '27/12/2026, between 6:00AM to 9:00AM (Kigali time)', arrivalInstructions: null as string | null, additionalInstructions: null as string | null,
  whatToBring: ['Bedsheets and blankets', 'Personal hygiene items', 'Comfortable clothing and shoes, including slippers'],
  confirmationDeadline: new Date('2099-12-16T12:00:00Z'), signatoryName: 'Obed Nsanzimfura' as string | null, signatoryTitle: 'Program Manager' as string | null, ...over,
});
/** The images of a PDF: the logo is one; the signature adds its image and its transparency mask. */
const images = (pdf: Uint8Array) => Buffer.from(pdf).toString('latin1').match(/\/Subtype \/Image/g)?.length ?? 0;
const pages = async (pdf: Uint8Array) => (await PDFDocument.load(pdf)).getPageCount();
const studentPdf = async (c: ReturnType<typeof camp>, student = { firstName: 'ISHIMWE', lastName: 'ISAAC' }, school = { name: 'CMUR', district: 'GAKENKE' }) => {
  const f = await letters.build({ camp: c, subjectName: 'Physics', student, school, reference: 'ROF/CAMP/2026/PHYS/0001', invitationId: '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b' });
  return { f, pdf: await letters.pdf(f.letter, f.subject) };
};

describe('camp letters: the final safeguards (owner 2026-12-11)', () => {
  it("Obed Nsanzimfura's signature only under his own name (case, accents and spacing aside)", () => {
    expect(SIGNATURE_OWNER).toBe('Obed Nsanzimfura');
    for (const name of ['Obed Nsanzimfura', 'OBED NSANZIMFURA', '  obed   nsanzimfura ', 'Obéd Nsanzimfura']) expect(signatureAllowed({ name })).toBe(true);
    for (const name of ['Jean Mugisha', 'Obed', 'Nsanzimfura', 'Obed Nsanzimfura Jr', 'Dr. Ingabire Obed Nsanzimfura', '']) expect(signatureAllowed({ name })).toBe(false);
    expect(signatureAllowed(null)).toBe(false);
  });

  it("a letter signed by another person shows that person's name and title, never Obed's signature", async () => {
    const obed = await studentPdf(camp());
    expect(images(obed.pdf)).toBeGreaterThanOrEqual(2);   // the logo and the signature
    const other = await studentPdf(camp({ signatoryName: 'Jean Mugisha', signatoryTitle: 'Executive Director' }));
    expect(other.f.letter.signatory).toEqual({ name: 'Jean Mugisha', title: 'Executive Director' });
    expect(images(other.pdf)).toBe(1);   // the logo only
    expect(await pages(other.pdf)).toBe(1);
    const none = await studentPdf(camp({ signatoryName: null, signatoryTitle: null }));
    expect(images(none.pdf)).toBe(1);
    // The school letter follows the same rule.
    const school = (signatoryName: string) => letters.schoolLetter({ name: 'CMUR', district: 'GAKENKE' }, [{ studentName: 'ISHIMWE ISAAC', olympiad: 'Physics', camp: camp({ signatoryName }) }]);
    expect(images(await letters.schoolPdf(await school('Obed Nsanzimfura')))).toBeGreaterThanOrEqual(2);
    expect(images(await letters.schoolPdf(await school('Jean Mugisha')))).toBe(1);
  });

  it('ordinary letters, and letters with unusually long names, schools and camp details, stay on one page and are never cut', async () => {
    expect(await pages((await studentPdf(camp())).pdf)).toBe(1);
    const long = camp({
      campName: 'Rwanda Olympiad Mathematics December Camp 2026 for Senior Secondary Students', venue: 'Groupe Scolaire Officiel de Butare (GSOB), Huye District, Southern Province',
      arrivalMode: 'PERIODS', arrivalPeriods: ['Morning (8:00–12:00)', 'Afternoon (12:00–17:00)'],
      departure: 'Sunday, 27 December 2026, between 6:00 AM and 9:00 AM (Kigali time)',
      arrivalInstructions: 'Report to the reception desk at the main gate with your student card and a copy of this letter.',
      additionalInstructions: 'Phones are allowed only in the evening study break.',
      whatToBring: ['Bedsheets and blankets', 'Personal hygiene items: toothpaste, toothbrush, soap, body lotion, towel, and other essentials',
        'Comfortable clothing and shoes, including slippers', 'A scientific calculator, a geometry set, notebooks and pens', "Any personal medication with a doctor's note", 'Your school uniform for the closing ceremony'],
    });
    const student = { firstName: 'NIYONSHUTI UWIMANA JEAN DE DIEU BOSCO', lastName: 'MUGISHA HABIMANA IRAKOZE' };
    const school = { name: 'Groupe Scolaire Saint Joseph Kabgayi — Ecole des Sciences Infirmières et Paramédicales', district: 'MUHANGA' };
    const { f, pdf } = await studentPdf(long, student, school);
    expect(await pages(pdf)).toBe(1);
    // Nothing shortened: the data drawn is the data given.
    expect(f.letter.student).toEqual({ name: 'NIYONSHUTI UWIMANA JEAN DE DIEU BOSCO MUGISHA HABIMANA IRAKOZE', school: school.name, district: 'MUHANGA' });
    expect(f.letter.camp.whatToBring).toHaveLength(6);
    expect(f.letter.camp.venue).toBe(long.venue);
  });

  it('a student in several camps gets one letter per camp, each with its own name', () => {
    const a = letterFileName('ISHIMWE ISAAC', 'Mathematics December Camp 2026');
    const b = letterFileName('ISHIMWE ISAAC', 'Physics December Camp 2026');
    expect([a, b]).toEqual(['ISHIMWE_ISAAC_Mathematics_December_Camp_2026.pdf', 'ISHIMWE_ISAAC_Physics_December_Camp_2026.pdf']);
  });

  it("a school's long list continues on further pages at the normal size; a short one is one page", async () => {
    const camps = ['Mathematics', 'Physics', 'Computing'].map((s, i) => camp({ id: `c${i}`, campName: `${s} December Camp 2026` }));
    const students = (n: number) => Array.from({ length: n }, (_, i) => ({ studentName: `STUDENT ${i + 1} UWIMANA MUGISHA HABIMANA`, olympiad: ['Mathematics', 'Physics', 'Computing'][i % 3], camp: camps[i % 3] }));
    expect(await pages(await letters.schoolPdf(await letters.schoolLetter({ name: 'CMUR', district: 'GAKENKE' }, students(4))))).toBe(1);
    const big = await letters.schoolLetter({ name: 'CMUR', district: 'GAKENKE' }, students(45));
    expect(big.students).toHaveLength(45);
    expect(await pages(await letters.schoolPdf(big))).toBeGreaterThan(1);
  });

  it('letters go over e-mails of at most 30', () => {
    expect(MAX_ATTACHED_LETTERS).toBe(30);
    expect(letterParts([]).map((p) => p.length)).toEqual([0]);
    expect(letterParts(Array.from({ length: 30 }, (_, i) => i)).map((p) => p.length)).toEqual([30]);
    expect(letterParts(Array.from({ length: 31 }, (_, i) => i)).map((p) => p.length)).toEqual([30, 1]);
    expect(letterParts(Array.from({ length: 75 }, (_, i) => i)).map((p) => p.length)).toEqual([30, 30, 15]);
  });

  it('the fingerprint of a notice: the same students, recipients and message whatever the order; anything different is a new notice', () => {
    const base = { invitationIds: ['b', 'a'], schools: true, schoolRecipients: { s1: ['X@school.rw', 'y@school.rw'] }, userIds: ['u2', 'u1'], emails: ['P@x.org'], message: 'Hello' };
    const same = { invitationIds: ['a', 'b', 'a'], schools: true, schoolRecipients: { s1: ['y@school.rw', 'x@school.rw'] }, userIds: ['u1', 'u2'], emails: ['p@x.org'], message: ' Hello ' };
    expect(noticeFingerprint(base)).toBe(noticeFingerprint(same));
    for (const change of [{ message: 'Hello again' }, { invitationIds: ['a'] }, { emails: [] }, { schools: false }, { userIds: ['u1'] }]) {
      expect(noticeFingerprint({ ...base, ...change })).not.toBe(noticeFingerprint(base));
    }
  });

  it('letters and e-mails link to the official LMS address, never the Netlify hosting address (owner 2026-12-12)', () => {
    const at = (appUrl: string | undefined) => new CampLettersService(prisma as never, {} as never, settings as never, { get: () => appUrl } as never);
    for (const hosting of ['https://roflms.netlify.app', 'https://roflms.netlify.app/', 'https://ROFLMS.netlify.app']) {
      expect(at(hosting).studentLink('inv-1')).toBe('https://lms.rwandaolympiadfoundation.org/student/camp-confirmation/inv-1');
      expect(at(hosting).schoolLink()).toBe('https://lms.rwandaolympiadfoundation.org/teacher/camp-invitations');
    }
    expect(at(undefined).appUrl()).toBe('https://lms.rwandaolympiadfoundation.org');
    expect(at('https://rof-staging.example.org/').appUrl()).toBe('https://rof-staging.example.org');   // staging keeps its own
  });

  it("the letter prints the short address and its link opens the student's own invitation (owner 2026-12-12)", async () => {
    const { f, pdf } = await studentPdf(camp());
    expect(f.letter.confirmation.shortLink).toBe('lms.rwandaolympiadfoundation.org/camp');
    expect(f.letter.confirmation.link).toBe('https://lms.rwandaolympiadfoundation.org/student/camp-confirmation/3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b');
    const doc = await PDFDocument.load(pdf);
    const uris = doc.getPages().flatMap((p) => {
      const annots = p.node.Annots();
      return annots ? annots.asArray().map((r) => String((doc.context.lookup(r) as any).get(PDFName.of('A'))?.get(PDFName.of('URI')) ?? '')) : [];
    });
    expect(uris.some((u) => u.includes('/student/camp-confirmation/3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b'))).toBe(true);
  });
});
