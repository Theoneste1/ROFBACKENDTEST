import { DEFAULT_BANKS, normalizeBanks } from '../banking/banking-rules.js';
import {
  canonicalJson, editionMessage, emailProblem, levelMismatch, MESSAGES, nameProblem, readCorrection, readRegistration, registrationFlags,
  registrationReference, registrationState, schoolKeyOf, statusChangeProblem,
  confirmationEmail, kigaliDay,
} from './registration.rules.js';

const BANKS = normalizeBanks([...DEFAULT_BANKS, { name: 'Five Digit Bank', active: true, minDigits: 5, maxDigits: 5 }, { name: 'Closed Bank', active: false, minDigits: null, maxDigits: null }]);
const EDITION = '7b0b1c6e-4f4a-4c39-9b1a-2f3d6a1e9c10';
const SCHOOL = '1d1a0c55-7a51-4e1f-8a5c-3c8c5b2f0a11';

const valid = () => ({
  editionId: EDITION,
  contact: { firstName: '  Jean  Paul ', lastName: 'Uwase', email: ' Jean@Example.RW ', phone: '0788 123 456', role: 'TEACHER' },
  school: { schoolId: SCHOOL },
  schoolType: 'PUBLIC',
  headTeacher: { firstName: 'Marie', lastName: "N'Dayisaba", email: 'head@example.rw', phone: '+250722000111' },
  coordinator: { firstName: 'Éric', lastName: 'Habimana-Mugisha', email: 'coord@example.rw', phone: '250788000222', testDeliveryEmail: 'tests@example.rw' },
  studentCounts: { primaryP5P6: 0, juniorS1S3: 12, seniorS4S5: 3 },
});

describe('competition registration rules', () => {
  it('accepts a valid form and normalises names, e-mails and phones', () => {
    const { value, errors } = readRegistration(valid(), BANKS);
    expect(errors).toEqual({});
    expect(value!.contact).toEqual({ firstName: 'Jean Paul', lastName: 'Uwase', email: 'jean@example.rw', phone: '+250788123456', role: 'TEACHER', roleOther: null });
    expect(value!.coordinator.phone).toBe('+250788000222');
    expect(value!.schoolBank).toBeNull();
  });

  it('names: letters, marks, spaces, apostrophes, hyphens and periods; no digits or symbols', () => {
    expect(nameProblem('Jean-Paul', 'x')).toBeNull();
    expect(nameProblem("O’Neil", 'x')).toBeNull();
    expect(nameProblem('J. K.', 'x')).toBeNull();
    expect(nameProblem('Jean2', 'x')).toBe(MESSAGES.nameLetters);
    expect(nameProblem('Jean@', 'x')).toBe(MESSAGES.nameLetters);
    expect(nameProblem('--', 'x')).toBe(MESSAGES.nameLetters);
    expect(nameProblem('   ', MESSAGES.firstName)).toBe(MESSAGES.firstName);
    expect(nameProblem('a'.repeat(61), 'x')).toBe(MESSAGES.nameLength);
  });

  it('e-mails need a domain with a TLD', () => {
    expect(emailProblem('a@b.rw')).toBeNull();
    expect(emailProblem('a@b')).toBe(MESSAGES.email);
    expect(emailProblem('a b@c.rw')).toBe(MESSAGES.email);
  });

  it('reports every problem by dotted path, and unknown fields', () => {
    const body = { ...valid(), extra: 1, contact: { ...valid().contact, firstName: 'J4n', phone: '123' }, studentCounts: { primaryP5P6: -1, juniorS1S3: 1.5, seniorS4S5: 'x' } };
    const { value, errors } = readRegistration(body, BANKS);
    expect(value).toBeNull();
    expect(errors).toMatchObject({
      extra: MESSAGES.unknownField, 'contact.firstName': MESSAGES.nameLetters, 'contact.phone': MESSAGES.phone,
      'studentCounts.primaryP5P6': MESSAGES.count, 'studentCounts.juniorS1S3': MESSAGES.count, 'studentCounts.seniorS4S5': MESSAGES.count,
    });
  });

  it('"Use our records": { useSchoolRecord: true } with an optional phone and tests e-mail; nothing else', () => {
    const rec = (c: object) => readRegistration({ ...valid(), coordinator: c }, BANKS);
    expect(rec({ useSchoolRecord: true }).value!.coordinator).toEqual({ fromRecord: true, phone: null, testDeliveryEmail: null });
    expect(rec({ useSchoolRecord: true, phone: '0788 123 456', testDeliveryEmail: 'Tests@School.RW' }).value!.coordinator)
      .toEqual({ fromRecord: true, phone: '+250788123456', testDeliveryEmail: 'tests@school.rw' });
    expect(rec({ useSchoolRecord: true, phone: '', testDeliveryEmail: '' }).value!.coordinator).toEqual({ fromRecord: true, phone: null, testDeliveryEmail: null });
    expect(rec({ useSchoolRecord: true, phone: '12' }).errors).toEqual({ 'coordinator.phone': MESSAGES.phone });
    expect(rec({ useSchoolRecord: false }).errors).toEqual({ 'coordinator.useSchoolRecord': MESSAGES.unknownField });
    expect(Object.keys(rec({ useSchoolRecord: true, email: 'x@y.rw' }).errors)).toEqual(['coordinator.email']);
  });

  it('at least one student; OTHER needs roleOther', () => {
    expect(readRegistration({ ...valid(), studentCounts: { primaryP5P6: 0, juniorS1S3: 0, seniorS4S5: 0 } }, BANKS).errors).toEqual({ studentCounts: MESSAGES.noStudents });
    expect(readRegistration({ ...valid(), contact: { ...valid().contact, role: 'OTHER' } }, BANKS).errors).toEqual({ 'contact.roleOther': MESSAGES.roleOther });
    expect(readRegistration({ ...valid(), contact: { ...valid().contact, role: 'OTHER', roleOther: 'Bursar' } }, BANKS).value!.contact.roleOther).toBe('Bursar');
  });

  it('the school: exactly one of schoolId and notListed (6-digit code)', () => {
    expect(readRegistration({ ...valid(), school: {} }, BANKS).errors).toEqual({ school: MESSAGES.school });
    expect(readRegistration({ ...valid(), school: { schoolId: SCHOOL, notListed: {} } }, BANKS).errors).toEqual({ school: MESSAGES.school });
    const notListed = { name: 'New School', code: '12345', province: 'Kigali City', district: 'Gasabo', sector: 'Remera' };
    expect(readRegistration({ ...valid(), school: { notListed } }, BANKS).errors).toEqual({ 'school.notListed.code': MESSAGES.schoolCode });
    expect(readRegistration({ ...valid(), school: { notListed: { ...notListed, code: '123456' } } }, BANKS).value!.school).toEqual({ notListed: { ...notListed, code: '123456', cell: null } });
  });

  it('banks: both fields or neither, an active bank of the list, its digits rule (spaces and hyphens removed)', () => {
    expect(readRegistration({ ...valid(), schoolBank: { bankName: 'Bank of Kigali Plc', accountNumber: '' } }, BANKS).errors).toEqual({ 'schoolBank.accountNumber': MESSAGES.bankBoth });
    expect(readRegistration({ ...valid(), schoolBank: { bankName: 'Unknown Bank', accountNumber: '12345' } }, BANKS).errors).toEqual({ 'schoolBank.bankName': MESSAGES.bankName });
    expect(readRegistration({ ...valid(), schoolBank: { bankName: 'Closed Bank', accountNumber: '12345' } }, BANKS).errors).toEqual({ 'schoolBank.bankName': MESSAGES.bankName });
    expect(readRegistration({ ...valid(), schoolBank: { bankName: 'Umwalimu SACCO', accountNumber: '1234' } }, BANKS).errors['schoolBank.accountNumber']).toMatch(/12 digits/);
    expect(readRegistration({ ...valid(), schoolBank: { bankName: 'Five Digit Bank', accountNumber: '123456' } }, BANKS).errors['schoolBank.accountNumber']).toMatch(/exactly 5 digits/);
    const ok = readRegistration({ ...valid(), coordinatorBank: { bankName: 'umwalimu sacco', accountNumber: '1234-5678 9012' } }, BANKS);
    expect(ok.value!.coordinatorBank).toEqual({ bankName: 'Umwalimu SACCO', accountNumber: '123456789012' });
  });

  it('a correction needs a reason and never the edition or the school', () => {
    expect(readCorrection({ schoolType: 'PRIVATE' }, BANKS).errors).toEqual({ reason: MESSAGES.reason });
    expect(readCorrection({ reason: 'Typo', school: { schoolId: SCHOOL } }, BANKS).errors).toEqual({ school: MESSAGES.unknownField });
    expect(readCorrection({ reason: 'Typo', schoolBank: null }, BANKS).value).toEqual({ reason: 'Typo', schoolBank: null });
  });

  it('flags, references, keys, status changes, edition state', () => {
    expect(levelMismatch({ primaryP5P6: 3, juniorS1S3: 0, seniorS4S5: 0 }, ['OL', 'AL'])).toBe(true);
    expect(levelMismatch({ primaryP5P6: 3, juniorS1S3: 0, seniorS4S5: 0 }, [])).toBe(false);
    expect(registrationFlags({ schoolId: null, counts: { primaryP5P6: 1, juniorS1S3: 0, seniorS4S5: 0 }, levels: null, headTeacher: { email: 'a@b.rw', phone: '+1' }, coordinator: { email: 'a@b.rw', phone: '+2' } }))
      .toEqual(['SCHOOL_NOT_LISTED', 'SAME_PERSON_CONTACTS']);
    expect(registrationReference(2027, 123)).toBe('ROC27-000123');
    expect(schoolKeyOf({ schoolId: 'x' })).toBe('id:x');
    expect(schoolKeyOf({ code: '123456' })).toBe('code:123456');
    expect(statusChangeProblem('SUBMITTED', 'SUBMITTED', null)).toEqual({ toStatus: expect.any(String) });
    expect(statusChangeProblem('SUBMITTED', 'APPROVED', null)).toBeNull();
    expect(statusChangeProblem('SUBMITTED', 'REJECTED', null)).toEqual({ reason: MESSAGES.reason });
    const now = new Date('2027-01-10T00:00:00Z');
    const e = { name: 'ROC 2027', status: 'OPEN', registrationOpensAt: new Date('2027-01-01'), registrationClosesAt: new Date('2027-02-01'), closedMessage: null };
    expect(registrationState(e, now)).toBe('OPEN');
    expect(editionMessage(e, now)).toBeNull();
    expect(registrationState({ ...e, registrationOpensAt: new Date('2027-01-20') }, now)).toBe('NOT_YET_OPEN');
    expect(editionMessage({ ...e, registrationOpensAt: new Date('2027-01-20') }, now)).toMatch(/opens on 20 January 2027/);
    expect(registrationState({ ...e, status: 'CLOSED' }, now)).toBe('CLOSED');
    expect(canonicalJson({ b: 1, a: { d: 2, c: [1, { f: 1, e: 2 }] } })).toBe('{"a":{"c":[1,{"e":2,"f":1}],"d":2},"b":1}');
  });
});

describe('confirmation e-mail (owner 2026-12-08)', () => {
  const facts = {
    schoolName: 'GS Example', editionName: 'ROC 2027', reference: 'ROC27-000007', coordinatorName: 'Jane Teacher',
    counts: { primaryP5P6: 0, juniorS1S3: 40, seniorS4S5: 10 }, testDeliveryEmail: 'tests@school.rw',
    competitionDate: new Date('2027-03-14T08:00:00Z'), schoolInformation: '  Venue: your school. Start at 9:00.  ',
    siteUrl: 'https://lms.rwandaolympiadfoundation.org/',
  };

  it('gives the competition date, the tests 2 days before, the information and the resource links to share', () => {
    const { title, body } = confirmationEmail(facts);
    expect(title).toBe('Registration received: ROC 2027 (ROC27-000007)');
    expect(body).toContain('Reference: ROC27-000007');
    expect(body).toContain('Students (estimated): P4–P6 0, S1–S3 40, S4–S5 10 (total 50)');
    expect(body).toContain('Subjects: Mathematics, Physics and Computing.');
    expect(body).toContain('Competition date: 14 March 2027.');
    expect(body).toContain('The competition tests will be e-mailed to tests@school.rw 2 days before the competition, on 12 March 2027.');
    expect(body).toContain('\nVenue: your school. Start at 9:00.\n');
    expect(body).toContain('Please share them with your students:');
    for (const slug of ['primary', 'juniors', 'seniors']) expect(body).toContain(`https://lms.rwandaolympiadfoundation.org/competitions/resources/${slug}`);
    expect(body).not.toMatch(/Test papers will be sent to|\/\/competitions/);
  });

  it('without a date, information or site: no date, no empty lines of information, no links', () => {
    const { body } = confirmationEmail({ ...facts, competitionDate: null, schoolInformation: ' ', siteUrl: null });
    expect(body).toContain('The competition tests will be e-mailed to tests@school.rw 2 days before the competition.');
    expect(body).not.toMatch(/Competition date|competitions\/resources|\n\n\n/);
  });

  it('dates are Kigali days', () => {
    expect(kigaliDay(new Date('2027-03-13T23:30:00Z'))).toBe('14 March 2027');   // 01:30 in Kigali
  });
});
