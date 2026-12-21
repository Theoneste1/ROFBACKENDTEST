/** Google Contacts sync PR 2: what an apply does per entry, what automatic saving may do alone, the "not saved" key. */
import { effective } from './google-contacts-apply.service.js';
import { autoApplicable, propose, skipKey, type RegistrationInput } from './google-contacts.rules.js';

describe('Google Contacts PR 2 rules', () => {
  it('effective: CREATE / RENAME unless skipped; REVIEW only with a choice; NONE / SKIP never', () => {
    expect(effective({ action: 'CREATE', choice: null })).toBe('CREATE');
    expect(effective({ action: 'RENAME', choice: null })).toBe('RENAME');
    expect(effective({ action: 'RENAME', choice: 'SKIP' })).toBeNull();
    expect(effective({ action: 'REVIEW', choice: null })).toBeNull();
    expect(effective({ action: 'REVIEW', choice: 'CREATE' })).toBe('CREATE');
    expect(effective({ action: 'REVIEW', choice: 'RENAME' })).toBe('RENAME');
    expect(effective({ action: 'NONE', choice: null })).toBeNull();
    expect(effective({ action: 'SKIP', choice: null })).toBeNull();
  });

  it('automatic saving: new numbers, and LMS contacts still named the LMS way — nothing else', () => {
    expect(autoApplicable({ action: 'CREATE', reason: 'NEW_NUMBER', googleCurrentName: null })).toBe(true);
    expect(autoApplicable({ action: 'RENAME', reason: 'MANAGED', googleCurrentName: 'GS Kigali T Jean MUNEZERO' })).toBe(true);
    expect(autoApplicable({ action: 'RENAME', reason: 'MANAGED', googleCurrentName: 'Jean (my cousin)' })).toBe(false);
    expect(autoApplicable({ action: 'RENAME', reason: 'NAME_MATCHES', googleCurrentName: 'Jean MUNEZERO' })).toBe(false);
    expect(autoApplicable({ action: 'RENAME', reason: 'NAMELESS', googleCurrentName: '' })).toBe(false);
    expect(autoApplicable({ action: 'REVIEW', reason: 'DIFFERENT_NAME', googleCurrentName: 'Mama' })).toBe(false);
  });

  it('a skip is per person: two people of a school sharing a number are skipped separately', () => {
    const reg: RegistrationInput = {
      registrationId: 'r1', schoolKey: 'name:lycee', schoolName: 'Lycee',
      headTeacher: { firstName: 'Emmanuel', lastName: 'HABIMANA', phone: '+250788000010' },
      contact: { firstName: 'Patrick', lastName: 'NIYONZIMA', phone: '+250788000011', role: 'DIRECTOR_OF_STUDIES' },
      coordinator: { firstName: 'Alice', lastName: 'UWASE', phone: '+250788000011' },
    };
    const skips = new Set([skipKey({ phone: '+250788000011', schoolKey: 'name:lycee', label: 'T', fullName: 'Alice UWASE' })]);
    const { proposals, counts } = propose([reg], [], skips);
    expect(proposals.map((p) => [p.fullName, p.action, p.reason])).toEqual([
      ['Emmanuel HABIMANA', 'CREATE', 'NEW_NUMBER'],
      ['Patrick NIYONZIMA', 'CREATE', 'NEW_NUMBER'],
      ['Alice UWASE', 'SKIP', 'OWNER_SKIPPED'],
    ]);
    expect(counts).toMatchObject({ create: 2, skipped: 1, review: 0 });
  });
});
