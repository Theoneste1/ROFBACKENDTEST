/**
 * The Parental Release Form (owner 2026-12-12): the owner's text word for word; only the camp's name and campsite
 * change, and the student's name is filled in; one page, whatever the names.
 */
import { PDFDocument } from 'pdf-lib';

import { CONSENT_FIELDS, campLabel, consentClauses, consentFileName, consentFormPdf } from './consent-form.js';
import { ROF_LOGO_JPEG_BASE64 } from './rof-logo.js';

const logoJpeg = new Uint8Array(Buffer.from(ROF_LOGO_JPEG_BASE64, 'base64'));
const data = { studentName: 'IGIRIJAMBO CYIZA Bienaimée', campName: 'December Camp 2026', subject: 'Physics', venue: 'EXCELLA SCHOOL, Kigali' };

describe('the Parental Release Form', () => {
  it("names the camp and its campsite in the owner's first clause (never \"Summer camp\", never the foundation twice)", () => {
    const [first, ...rest] = consentClauses(data);
    expect(first.text).toBe('I agree to allow Rwanda Olympiad Foundation (ROF) to be temporarily in charge of my child while they attend the Rwanda Olympiad Foundation December Camp 2026 (Physics). The campsite is EXCELLA SCHOOL, Kigali.');
    expect(rest[0].text).toBe("I am responsible for my child's drop and pick up at the designed campsite.");
    expect(rest[1].text).toBe('I agree to enable Rwanda Olympiad Foundation (ROF) to take my child to medical facilities in case of concerns.');
    expect(rest[2].text).toMatch(/^I agree that Rwanda Olympiad Foundation \(ROF\) may collect, refer to, and use video recordings/);
    expect(rest[2].items).toHaveLength(3);
    expect(campLabel({ campName: 'Rwanda Olympiad Physics December Camp', subject: 'Physics' })).toBe('Rwanda Olympiad Physics December Camp');
    expect(campLabel({ campName: 'December Camp 2026', subject: null })).toBe('Rwanda Olympiad Foundation December Camp 2026');
    expect(JSON.stringify(consentClauses(data))).not.toMatch(/summer/i);
  });

  it("asks for the owner's seven details, then the parent's signature and the date", () => {
    expect(CONSENT_FIELDS).toEqual([
      'Student Name:', "Parent's Name:", "Parent's Phone Number:", 'Other Phone Number in case the first is not available:',
      "Parent's Email Address:", 'Medical Conditions or Medication taken by child:', 'Insurance Provider:',
    ]);
  });

  it('is one A4 page, also with a very long name and characters the standard fonts cannot draw', async () => {
    for (const studentName of [data.studentName, 'NIYONSHUTI UWIMANA JEAN DE DIEU BOSCO MUGISHA HABIMANA IRAKOZE NSENGIYUMVA', 'Ŵiłłïam 😀 Ntwari']) {
      const pdf = await consentFormPdf({ ...data, studentName }, { logoJpeg });
      const doc = await PDFDocument.load(pdf);
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getTitle()).toContain('Parental Release Form');
    }
  });

  it('file name: the student, letters and digits only', () => {
    expect(consentFileName('IGIRIJAMBO CYIZA Bienaimée')).toBe('Parental_Release_Form_IGIRIJAMBO_CYIZA_Bienaimee.pdf');
    expect(consentFileName('  ')).toBe('Parental_Release_Form.pdf');
  });
});
