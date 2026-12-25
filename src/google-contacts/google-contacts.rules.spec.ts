/**
 * Google Contacts sync (owner 2026-12-14): who is saved, under which name, and what happens to the owner's existing
 * contacts — with the owner's own examples (GS Kigali, Catherine KAZIBERA, Jean de Dieu MUNEZERO).
 */
import type { GooglePerson } from './people-api.js';
import {
  CLIENT_DATA_KEY, autoApplicable, sharedKey, buildPeople, classify, contactName, indexGoogle, looksLikeConvention, namesCompatible, personKey, propose, schoolPeople,
  usablePhone, type Proposal, type RegistrationInput,
} from './google-contacts.rules.js';

const reg = (over: Partial<RegistrationInput> = {}): RegistrationInput => ({
  registrationId: 'r1', schoolKey: 'id:s1', schoolName: 'GS Kigali',
  headTeacher: { firstName: 'Catherine', lastName: 'KAZIBERA', phone: '+250787149603' },
  contact: { firstName: 'Jean de Dieu', lastName: 'MUNEZERO', phone: '+250788111222', role: 'TEACHER' },
  coordinator: { firstName: 'Jean de Dieu', lastName: 'MUNEZERO', phone: '+250788111222' },
  ...over,
});
let n = 0;
const g = (name: string | null, phones: string[], key?: string): GooglePerson => ({
  resourceName: `people/c${++n}`, etag: 'e', names: name === null ? [] : [{ displayName: name }],
  phoneNumbers: phones.map((value) => ({ value })), clientData: key ? [{ key: CLIENT_DATA_KEY, value: key }] : [],
});

describe('Google Contacts: names', () => {
  it('"<School> HT|T <Full name>", school and person exactly as registered (spaces tidied only)', () => {
    expect(contactName('GS Kigali', 'HT', 'Catherine KAZIBERA')).toBe('GS Kigali HT Catherine KAZIBERA');
    expect(contactName(' Lycee de  Kigali ', 'T', 'Patrick')).toBe('Lycee de Kigali T Patrick');
    expect(contactName('gs kigali', 'T', 'jean munezero')).toBe('gs kigali T jean munezero');   // no capitalising (owner)
  });
  it('the same person: an identifying word in common, ignoring accents, case and "de"', () => {
    expect(namesCompatible('Catherine KAZIBERA', 'kazibera catherine')).toBe(true);
    expect(namesCompatible('Jean de Dieu MUNEZERO', 'Munezero J.')).toBe(true);
    expect(namesCompatible('Hélène Uwase', 'Helene')).toBe(true);
    expect(namesCompatible('Jean de Dieu', 'Marie de Lourdes')).toBe(false);   // "de" is not a name
    expect(namesCompatible('Mama', 'Catherine KAZIBERA')).toBe(false);
  });
  it('phone numbers: every way of writing a Rwanda number is the same number', () => {
    for (const v of ['0787149603', '+250787149603', '+250 787 149 603', '00250787149603', '0787-149-603']) expect(usablePhone(v)).toBe('+250787149603');
    expect(usablePhone('')).toBeNull();
    expect(usablePhone('n/a')).toBeNull();
  });
  it('a name already following a convention', () => {
    expect(looksLikeConvention('GS Huye HT Paul')).toBe(true);
    expect(looksLikeConvention('Catherine KAZIBERA')).toBe(false);
  });
});

describe('Google Contacts: who is saved for one school', () => {
  it('the screenshot case: contact person = coordinating teacher → ONE teacher contact; the head teacher separately', () => {
    const s = schoolPeople(reg());
    expect(s.people.map((p) => [p.targetName, p.phone, p.sources])).toEqual([
      ['GS Kigali HT Catherine KAZIBERA', '+250787149603', ['HEAD_TEACHER']],
      ['GS Kigali T Jean de Dieu MUNEZERO', '+250788111222', ['CONTACT', 'COORDINATOR']],
    ]);
    expect(s.merged).toBe(1);
    expect(s.others).toEqual([]);
  });
  it('different contact person and coordinator: both saved', () => {
    const s = schoolPeople(reg({ coordinator: { firstName: 'Patrick', lastName: 'NIYONZIMA', phone: '0788999000' } }));
    expect(s.people.map((p) => p.targetName)).toEqual(['GS Kigali HT Catherine KAZIBERA', 'GS Kigali T Jean de Dieu MUNEZERO', 'GS Kigali T Patrick NIYONZIMA']);
  });
  it('the contact person IS the head teacher (same number): one HT contact', () => {
    const s = schoolPeople(reg({ contact: { firstName: 'Catherine', lastName: 'Kazibera', phone: '0787149603', role: 'HEAD_TEACHER' } }));
    expect(s.people[0]).toMatchObject({ label: 'HT', sources: ['HEAD_TEACHER', 'CONTACT'] });
    expect(s.people).toHaveLength(2);
  });
  it('same number, different names: never merged, reviewed', () => {
    const s = schoolPeople(reg({ coordinator: { firstName: 'Alice', lastName: 'UWASE', phone: '+250788111222' } }));
    expect(s.people.map((p) => p.fullName)).toEqual(['Catherine KAZIBERA', 'Jean de Dieu MUNEZERO']);
    expect(s.others).toEqual([expect.objectContaining({ fullName: 'Alice UWASE', action: 'REVIEW', reason: 'SAME_PHONE_DIFFERENT_NAMES' })]);
  });
  it('a deputy head, director of studies or other role is a teacher (T) — owner decision', () => {
    for (const role of ['DEPUTY_HEAD_TEACHER', 'DIRECTOR_OF_STUDIES', 'OTHER']) {
      const s = schoolPeople(reg({ contact: { firstName: 'Eric', lastName: 'MUGISHA', phone: '0788333444', role } }));
      expect(s.people.find((p) => p.fullName === 'Eric MUGISHA')).toMatchObject({ label: 'T', targetName: 'GS Kigali T Eric MUGISHA' });
    }
  });
  it('a contact person who says "head teacher" with another number: reviewed (a second number, or a different person)', () => {
    expect(schoolPeople(reg({ contact: { firstName: 'Catherine', lastName: 'KAZIBERA', phone: '0788555666', role: 'HEAD_TEACHER' } })).others[0])
      .toMatchObject({ action: 'REVIEW', reason: 'HEAD_TEACHER_SECOND_PHONE' });
    expect(schoolPeople(reg({ contact: { firstName: 'Paul', lastName: 'KAGABO', phone: '0788555666', role: 'HEAD_TEACHER' } })).others[0])
      .toMatchObject({ action: 'REVIEW', reason: 'CONTACT_SAYS_HEAD_TEACHER' });
  });
  it('no usable number: skipped until one is given', () => {
    const s = schoolPeople(reg({ coordinator: { firstName: 'Paul', lastName: 'KAGABO', phone: 'none' } }));
    expect(s.others).toEqual([expect.objectContaining({ fullName: 'Paul KAGABO', action: 'SKIP', reason: 'NO_PHONE', phone: '' })]);
  });
  it('a number registered in two schools: reviewed in both, never saved under one of them', () => {
    const b = buildPeople([reg(), reg({ registrationId: 'r2', schoolKey: 'id:s2', schoolName: 'GS Huye', headTeacher: { firstName: 'Paul', lastName: 'KAGABO', phone: '0788000001' } })]);
    // Jean de Dieu's number is registered for both schools: reviewed in both; the head teachers' numbers are unique.
    expect(b.people.map((p) => p.targetName).sort()).toEqual(['GS Huye HT Paul KAGABO', 'GS Kigali HT Catherine KAZIBERA']);
    expect(b.others.filter((p) => p.reason === 'PHONE_IN_SEVERAL_SCHOOLS').map((p) => `${p.schoolName}: ${p.fullName}`).sort())
      .toEqual(['GS Huye: Jean de Dieu MUNEZERO', 'GS Kigali: Jean de Dieu MUNEZERO']);
  });
});

describe('Google Contacts: the owner\'s existing contacts', () => {
  const person = (): Proposal => schoolPeople(reg()).people[0];   // GS Kigali HT Catherine KAZIBERA, +250787149603
  it('no contact with the number → create', () => {
    expect(classify(person(), indexGoogle([g('Someone', ['0788000000'])]))).toMatchObject({ action: 'CREATE', reason: 'NEW_NUMBER' });
  });
  it('the owner\'s example: "Catherine KAZIBERA" with the number written differently → renamed, not duplicated', () => {
    const c = g('Catherine KAZIBERA', ['0787 149 603']);
    expect(classify(person(), indexGoogle([c]))).toMatchObject({ action: 'RENAME', reason: 'NAME_MATCHES', googleResourceName: c.resourceName, googleCurrentName: 'Catherine KAZIBERA', targetName: 'GS Kigali HT Catherine KAZIBERA' });
  });
  it('a contact with no name, or only the number as its name → renamed', () => {
    expect(classify(person(), indexGoogle([g(null, ['+250787149603'])]))).toMatchObject({ action: 'RENAME', reason: 'NAMELESS' });
    expect(classify(person(), indexGoogle([g('+250 787 149 603', ['+250787149603'])]))).toMatchObject({ action: 'RENAME', reason: 'NAMELESS' });
  });
  it('already named by the convention → nothing to do', () => {
    expect(classify(person(), indexGoogle([g('GS Kigali HT Catherine KAZIBERA', ['+250787149603'])]))).toMatchObject({ action: 'NONE', reason: 'ALREADY_CORRECT' });
  });
  it('another person\'s name on the number → never renamed, reviewed', () => {
    expect(classify(person(), indexGoogle([g('Mama', ['+250787149603'])]))).toMatchObject({ action: 'REVIEW', reason: 'DIFFERENT_NAME' });
    expect(classify(person(), indexGoogle([g('GS Huye HT Paul KAGABO', ['+250787149603'])]))).toMatchObject({ action: 'REVIEW', reason: 'OTHER_CONVENTION_NAME' });
  });
  it('several contacts with the number → reviewed', () => {
    expect(classify(person(), indexGoogle([g('Catherine', ['+250787149603']), g('Cathy K', ['0787149603'])]))).toMatchObject({ action: 'REVIEW', reason: 'SEVERAL_CONTACTS' });
  });
  it('a contact this LMS manages (client data key) → found by key, even after the number changed', () => {
    const p = person();
    const managed = g('GS Kigali HT Catherine K.', ['0788123123'], personKey(p.phone));
    expect(classify(p, indexGoogle([managed]))).toMatchObject({ action: 'RENAME', reason: 'MANAGED', googleResourceName: managed.resourceName });
  });
  it('one contact holding two people\'s numbers → both reviewed', () => {
    const r = propose([reg()], [g('Kazibera Munezero family', ['+250787149603', '+250788111222'])]);
    expect(r.proposals.map((p) => [p.fullName, p.action, p.reason])).toEqual([
      ['Catherine KAZIBERA', 'REVIEW', 'CONTACT_HAS_SEVERAL_PEOPLE'],
      ['Jean de Dieu MUNEZERO', 'REVIEW', 'CONTACT_HAS_SEVERAL_PEOPLE'],
    ]);
  });
  it('the report counts', () => {
    const r = propose(
      [reg(), reg({ registrationId: 'r2', schoolKey: 'id:s2', schoolName: 'Lycee de Kigali', headTeacher: { firstName: 'Emmanuel', lastName: '', phone: '0788000010' }, contact: { firstName: 'Patrick', lastName: '', phone: '0788000011', role: 'TEACHER' }, coordinator: { firstName: 'Patrick', lastName: '', phone: '' } })],
      [g('Catherine KAZIBERA', ['0787149603']), g('Lycee de Kigali HT Emmanuel', ['0788000010'])],
    );
    expect(r.counts).toEqual({
      schools: 2, headTeachers: 2, teachers: 2, lmsTeachers: 0, create: 2, rename: 1, alreadyCorrect: 1, review: 0, skipped: 1,
      duplicatesAvoided: 1, googleContactsRead: 2, schoolsWithChanges: 2,
    });
  });
});

describe('Google Contacts: LMS teachers (owner 2026-12-25)', () => {
  const teacherOnly = (teachers: RegistrationInput['teachers']): RegistrationInput => ({
    registrationId: null, schoolKey: 'id:s9', schoolName: 'EP Nyamata',
    headTeacher: { firstName: '', lastName: '', phone: '' }, contact: { firstName: '', lastName: '', phone: '', role: '' },
    coordinator: { firstName: '', lastName: '', phone: '' }, teachers,
  });
  it('an LMS teacher of a registered school: "<School as registered> T <Full name>"', () => {
    const s = schoolPeople(reg({ teachers: [{ firstName: 'Alice', lastName: 'UWASE', phone: '0788333444' }] }));
    expect(s.people.map((p) => [p.targetName, p.sources])).toEqual([
      ['GS Kigali HT Catherine KAZIBERA', ['HEAD_TEACHER']],
      ['GS Kigali T Jean de Dieu MUNEZERO', ['CONTACT', 'COORDINATOR']],
      ['GS Kigali T Alice UWASE', ['LMS_TEACHER']],
    ]);
  });
  it('a teacher already in the registration (same number, same person) is one contact; the head teacher stays HT', () => {
    const s = schoolPeople(reg({ teachers: [{ firstName: 'Catherine', lastName: 'Kazibera', phone: '+250 787 149 603' }, { firstName: 'Jean', lastName: 'Munezero', phone: '0788111222' }] }));
    expect(s.people.map((p) => [p.label, p.fullName, p.sources])).toEqual([
      ['HT', 'Catherine KAZIBERA', ['HEAD_TEACHER', 'LMS_TEACHER']],
      ['T', 'Jean de Dieu MUNEZERO', ['CONTACT', 'COORDINATOR', 'LMS_TEACHER']],
    ]);
    expect(s.merged).toBe(3);
  });
  it('the same number with another name → review, never merged', () => {
    const s = schoolPeople(reg({ teachers: [{ firstName: 'Patrick', lastName: 'HABIMANA', phone: '0788111222' }] }));
    expect(s.others.map((p) => [p.fullName, p.action, p.reason])).toEqual([['Patrick HABIMANA', 'REVIEW', 'SAME_PHONE_DIFFERENT_NAMES']]);
  });
  it('a school known only from its LMS teachers: its directory name, no empty sections skipped', () => {
    const s = schoolPeople(teacherOnly([{ firstName: 'Eric', lastName: 'MUGISHA', phone: '0788555666' }]));
    expect(s.people.map((p) => [p.targetName, p.registrationId])).toEqual([['EP Nyamata T Eric MUGISHA', null]]);
    expect(s.others).toEqual([]);
  });
  it('counted in the report', () => {
    const r = propose([reg({ teachers: [{ firstName: 'Alice', lastName: 'UWASE', phone: '0788333444' }] }), teacherOnly([{ firstName: 'Eric', lastName: 'MUGISHA', phone: '0788555666' }])], []);
    expect(r.counts).toMatchObject({ schools: 2, teachers: 3, lmsTeachers: 2, create: 4 });
  });
});

describe('Google Contacts: one review per person (owner 2026-12-25)', () => {
  it('contact person = coordinating teacher on the head teacher number: saved as a teacher too, no review (owner 2026-12-25)', () => {
    const s = schoolPeople(reg({
      contact: { firstName: 'Misago', lastName: 'Venuste', phone: '0787149603', role: 'TEACHER' },
      coordinator: { firstName: 'Misago', lastName: 'Venuste', phone: '+250787149603' },
    }));
    expect(s.others).toEqual([]);
    expect(s.people.map((p) => [p.targetName, p.action, p.reason, p.sources])).toEqual([
      ['GS Kigali HT Catherine KAZIBERA', 'CREATE', 'NEW_NUMBER', ['HEAD_TEACHER']],
      ['GS Kigali T Misago Venuste', 'CREATE', 'SHARED_WITH_HEAD_TEACHER', ['CONTACT', 'COORDINATOR']],
    ]);
    expect(s.people[1].key).toBe(sharedKey('+250787149603', 'Misago Venuste'));
    expect(s.people[1].key).not.toBe(s.people[0].key);
  });
  it('the two contacts on one number never mix: created next to the head teacher, then both already correct', () => {
    const r = reg({ contact: { firstName: 'Misago', lastName: 'Venuste', phone: '0787149603', role: 'TEACHER' }, coordinator: { firstName: 'Misago', lastName: 'Venuste', phone: '0787149603' } });
    const first = propose([r], [g('GS Kigali HT Catherine KAZIBERA', ['0787149603'], personKey('+250787149603'))]);
    expect(first.proposals.map((p) => [p.fullName, p.action, p.reason])).toEqual([
      ['Catherine KAZIBERA', 'NONE', 'ALREADY_CORRECT'], ['Misago Venuste', 'CREATE', 'SHARED_WITH_HEAD_TEACHER'],
    ]);
    expect(autoApplicable(first.proposals[1])).toBe(true);
    const later = propose([r], [
      g('GS Kigali HT Catherine KAZIBERA', ['0787149603'], personKey('+250787149603')),
      g('GS Kigali T Misago Venuste', ['0787149603'], sharedKey('+250787149603', 'Misago Venuste')),
    ]);
    expect(later.proposals.map((p) => [p.fullName, p.action])).toEqual([['Catherine KAZIBERA', 'NONE'], ['Misago Venuste', 'NONE']]);
    expect(later.counts.review).toBe(0);
  });
  it('the contact person alone on the head teacher number (coordinator elsewhere): still reviewed', () => {
    const s = schoolPeople(reg({ contact: { firstName: 'Misago', lastName: 'Venuste', phone: '0787149603', role: 'TEACHER' }, coordinator: { firstName: 'Alice', lastName: 'UWASE', phone: '0788333444' } }));
    expect(s.others.map((p) => [p.fullName, p.reason])).toEqual([['Misago Venuste', 'SAME_PHONE_DIFFERENT_NAMES']]);
  });
  it('two different people on the head teacher number: two review entries', () => {
    const s = schoolPeople(reg({
      contact: { firstName: 'Misago', lastName: 'Venuste', phone: '0787149603', role: 'TEACHER' },
      coordinator: { firstName: 'Alice', lastName: 'UWASE', phone: '0787149603' },
    }));
    expect(s.others.map((p) => p.fullName)).toEqual(['Misago Venuste', 'Alice UWASE']);
  });
});

