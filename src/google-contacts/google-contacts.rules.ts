/**
 * Google Contacts sync (owner 2026-12-14): the rules, with no database or Google access (unit-tested in
 * google-contacts.rules.spec.ts).
 *
 * Who is saved: from each school's latest registration (not rejected or withdrawn), the head teacher (HT), the contact
 * person (T, whatever their role — owner: Deputy head / Director of studies / Other are T too) and the coordinating
 * teacher (T). The name is "<School> HT|T <Full name>" with the school name as typed on the form and the person's name
 * exactly as registered (owner decisions 2026-12-14).
 *
 * One person, one contact: sections with the SAME number and a compatible name are one person (contact = coordinator,
 * contact = head teacher). The same number with a different name is never merged: the owner reviews it. So is a number
 * found in several schools, a contact person who says they are the head teacher but differs from the head-teacher
 * section, and anything ambiguous in the owner's Google Contacts.
 *
 * Matching the owner's contacts: by phone number (E.164, Google's canonical form or our Rwanda-aware normaliser), then
 *  - the contact this application manages for that person (client data key)  → NONE or RENAME;
 *  - no contact with the number                                              → CREATE;
 *  - one contact, already named by the convention                            → NONE;
 *  - one contact without a name, or with the same person's name              → RENAME;
 *  - one contact with another name, or several contacts with the number      → REVIEW (never renamed automatically).
 * Nothing is ever deleted.
 *
 * LMS teachers (owner 2026-12-25): every active Teacher account with a phone number joins its school's people (each
 * school it is actively assigned to) as "<School> T <Full name>" (source LMS_TEACHER). The school name is the one typed
 * on the school's registration when the school registered, otherwise the directory name. A teacher already in the
 * registration (same number, compatible name) is the same person: one contact, the registration's label (HT stays HT).
 *
 * Shared with the head teacher (owner 2026-12-25): when the contact person and the coordinating teacher are the same
 * person but the school gave the head teacher's number, they are not reviewed: saved as a teacher too (a second contact
 * with that number, reason SHARED_WITH_HEAD_TEACHER, its own key so the two contacts never mix).
 */
import { normalisePhone } from '../schools/directory/school-contacts.js';
import type { GooglePerson } from './people-api.js';
import { sha256hex } from './token-crypto.js';

export type Label = 'HT' | 'T';
export type Source = 'HEAD_TEACHER' | 'CONTACT' | 'COORDINATOR' | 'LMS_TEACHER';
export type Action = 'CREATE' | 'RENAME' | 'NONE' | 'REVIEW' | 'SKIP';
/** The proposal actions (named: an `action: '…'` literal would read as an audit action to audit-categories.spec). */
export const ACT = { CREATE: 'CREATE', RENAME: 'RENAME', NONE: 'NONE', REVIEW: 'REVIEW', SKIP: 'SKIP' } as const satisfies Record<Action, Action>;

export interface PersonInput { firstName: string; lastName: string; phone: string }
export interface RegistrationInput {
  /** Null for a school known only from its LMS teachers (it has no registration). */
  registrationId: string | null;
  schoolKey: string;
  schoolName: string;
  headTeacher: PersonInput;
  contact: PersonInput & { role: string };
  coordinator: PersonInput;
  /** Active LMS Teacher accounts of this school (owner 2026-12-25). */
  teachers?: PersonInput[];
}

export interface Proposal {
  key: string;
  schoolKey: string;
  schoolName: string;
  registrationId: string | null;
  label: Label;
  fullName: string;
  phone: string;
  sources: Source[];
  targetName: string;
  action: Action;
  reason: string;
  detail: string | null;
  googleResourceName: string | null;
  googleCurrentName: string | null;
}

/** The private key this application writes on the contacts it manages (Google "client data"). */
export const CLIENT_DATA_KEY = 'rofLmsKey';
const SOURCE_WORDS: Record<Source, string> = { HEAD_TEACHER: 'head teacher', CONTACT: 'contact person', COORDINATOR: 'coordinating teacher', LMS_TEACHER: 'LMS teacher account' };

export const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
export const fullNameOf = (p: { firstName: string; lastName: string }) => clean(`${p.firstName} ${p.lastName}`);
export const contactName = (school: string, label: Label, fullName: string) => clean(`${clean(school)} ${label} ${clean(fullName)}`);
/** A stable key per person (the number, hashed: the key is stored in Google and is not itself a phone number). */
export const personKey = (phone: string) => `rof-lms:${sha256hex(phone).slice(0, 24)}`;
/** The key of a teacher saved on the head teacher's number (owner 2026-12-25): the number and the name. */
export const sharedKey = (phone: string, fullName: string) => personKey(`${phone}|${clean(fullName).toLowerCase()}`);
export const SHARED_WITH_HEAD_TEACHER = 'SHARED_WITH_HEAD_TEACHER';
/** The key a proposal's contact carries in Google. */
export const keyOf = (p: { phone: string; fullName: string; reason: string }) => (p.reason === SHARED_WITH_HEAD_TEACHER ? sharedKey(p.phone, p.fullName) : personKey(p.phone));

/** A number in E.164, or null (missing or not a phone number). */
export function usablePhone(raw: string | null | undefined): string | null {
  const v = clean(raw);
  return v ? normalisePhone(v) : null;
}

const STOP = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'van', 'von', 'der', 'den', 'mr', 'mrs', 'ms', 'dr', 'sir', 'madam']);
/** The words of a name that identify someone: lower case, without accents, at least 3 letters, not "de", "la"… */
export function nameTokens(name: string): Set<string> {
  return new Set(name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 3 && !STOP.has(t)));
}
/** Two names of the same person: they share an identifying word (a first name or a surname). */
export function namesCompatible(a: string, b: string): boolean {
  const ta = nameTokens(a);
  for (const t of nameTokens(b)) if (ta.has(t)) return true;
  return false;
}
export const isNameless = (name: string) => !clean(name) || /^[\d\s+().-]*$/.test(name);
/** A name already following "<something> HT|T <something>". */
export const looksLikeConvention = (name: string) => /^\S.*\s(HT|T)\s\S/.test(clean(name));

export function displayNameOf(p: GooglePerson): string {
  const n = p.names[0];
  return clean(n?.displayName ?? `${n?.givenName ?? ''} ${n?.familyName ?? ''}`);
}

function draft(reg: RegistrationInput, label: Label, fullName: string, phone: string, sources: Source[]): Proposal {
  return {
    key: phone ? personKey(phone) : '', schoolKey: reg.schoolKey, schoolName: clean(reg.schoolName), registrationId: reg.registrationId,
    label, fullName, phone, sources, targetName: contactName(reg.schoolName, label, fullName),
    action: ACT.CREATE, reason: 'NEW_NUMBER', detail: null, googleResourceName: null, googleCurrentName: null,
  };
}

/** The people of one school (one per number) and the entries the owner must look at (review) or that are skipped. */
export function schoolPeople(reg: RegistrationInput): { people: Proposal[]; others: Proposal[]; merged: number } {
  const people: Proposal[] = [];
  const others: Proposal[] = [];
  let merged = 0;
  const add = (source: Source, p: PersonInput, label: Label) => {
    const name = fullNameOf(p);
    if (!name && !clean(p.phone)) return; // an empty section (a school known only from its LMS teachers)
    const phone = usablePhone(p.phone);
    if (!phone) {
      others.push({ ...draft(reg, label, name, '', [source]), action: ACT.SKIP, reason: 'NO_PHONE', detail: `No usable phone number for the ${SOURCE_WORDS[source]}.` });
      return;
    }
    const same = people.find((x) => x.phone === phone);
    if (same) {
      if (namesCompatible(same.fullName, name)) {
        if (!same.sources.includes(source)) same.sources.push(source);
        merged++;
        return;
      }
      // The same person already waiting for review (contact person = coordinating teacher, both on the head
      // teacher's number): one review entry with both sections, decided once (owner 2026-12-25).
      const waiting = others.find((x) => x.action === ACT.REVIEW && x.reason === 'SAME_PHONE_DIFFERENT_NAMES' && x.phone === phone && namesCompatible(x.fullName, name));
      if (waiting) {
        if (!waiting.sources.includes(source)) waiting.sources.push(source);
        merged++;
        return;
      }
      others.push({
        ...draft(reg, label, name, phone, [source]), action: ACT.REVIEW, reason: 'SAME_PHONE_DIFFERENT_NAMES',
        detail: `Same number as ${same.fullName} (${same.sources.map((s) => SOURCE_WORDS[s]).join(', ')}), but a different name.`,
      });
      return;
    }
    people.push(draft(reg, label, name, phone, [source]));
  };

  add('HEAD_TEACHER', reg.headTeacher, 'HT');
  const ht = people[0];
  const contactPhone = usablePhone(reg.contact.phone);
  if (reg.contact.role === 'HEAD_TEACHER' && ht && contactPhone && contactPhone !== ht.phone) {
    const name = fullNameOf(reg.contact);
    const compatible = namesCompatible(ht.fullName, name);
    others.push({
      ...draft(reg, 'HT', name, contactPhone, ['CONTACT']), action: ACT.REVIEW,
      reason: compatible ? 'HEAD_TEACHER_SECOND_PHONE' : 'CONTACT_SAYS_HEAD_TEACHER',
      detail: compatible
        ? `The head teacher ${ht.fullName} gave a second number as the contact person.`
        : `The contact person says they are the head teacher, but the head teacher section names ${ht.fullName}.`,
    });
  } else {
    add('CONTACT', reg.contact, 'T');
  }
  add('COORDINATOR', reg.coordinator, 'T');
  for (const t of reg.teachers ?? []) add('LMS_TEACHER', t, 'T');
  // The contact person and the coordinating teacher are one person on the head teacher's number: a teacher, not a review.
  const htPhone = people.find((x) => x.sources.includes('HEAD_TEACHER'))?.phone;
  for (const x of [...others]) {
    if (x.action === ACT.REVIEW && x.reason === 'SAME_PHONE_DIFFERENT_NAMES' && x.label === 'T' && x.phone === htPhone
      && x.sources.includes('CONTACT') && x.sources.includes('COORDINATOR')) {
      others.splice(others.indexOf(x), 1);
      people.push({ ...x, key: sharedKey(x.phone, x.fullName), action: ACT.CREATE, reason: SHARED_WITH_HEAD_TEACHER,
        detail: `Contact person and coordinating teacher, on the head teacher's number (${people.find((y) => y.phone === htPhone)!.fullName}): saved as a teacher too.` });
    }
  }
  return { people, others, merged };
}

/** Every school's people; a number found in several schools goes to review in each of them. */
export function buildPeople(regs: RegistrationInput[]): { people: Proposal[]; others: Proposal[]; merged: number } {
  const people: Proposal[] = [];
  const others: Proposal[] = [];
  let merged = 0;
  for (const r of regs) {
    const s = schoolPeople(r);
    people.push(...s.people);
    others.push(...s.others);
    merged += s.merged;
  }
  const schoolsOf = new Map<string, Set<string>>();
  for (const p of people) {
    const set = schoolsOf.get(p.phone) ?? new Set<string>();
    set.add(p.schoolName);
    schoolsOf.set(p.phone, set);
  }
  const unique: Proposal[] = [];
  for (const p of people) {
    const schools = schoolsOf.get(p.phone)!;
    if (schools.size > 1) others.push({ ...p, action: ACT.REVIEW, reason: 'PHONE_IN_SEVERAL_SCHOOLS', detail: `The same number is registered for ${[...schools].sort().join(', ')}.` });
    else unique.push(p);
  }
  return { people: unique, others, merged };
}

export interface GoogleIndex { byPhone: Map<string, GooglePerson[]>; byKey: Map<string, GooglePerson> }

/** The owner's contacts by phone number (and the ones this application manages, by key). */
export function indexGoogle(contacts: GooglePerson[]): GoogleIndex {
  const byPhone = new Map<string, GooglePerson[]>();
  const byKey = new Map<string, GooglePerson>();
  for (const c of contacts) {
    const phones = new Set<string>();
    for (const n of c.phoneNumbers) {
      const p = usablePhone(n.canonicalForm) ?? usablePhone(n.value);
      if (p) phones.add(p);
    }
    for (const p of phones) byPhone.set(p, [...(byPhone.get(p) ?? []), c]);
    const key = c.clientData.find((d) => d.key === CLIENT_DATA_KEY)?.value;
    if (key) byKey.set(key, c);
  }
  return { byPhone, byKey };
}

/** What to do for one person, given the owner's contacts. */
export function classify(p: Proposal, index: GoogleIndex): Proposal {
  const managed = index.byKey.get(p.key);
  if (!managed && p.reason === SHARED_WITH_HEAD_TEACHER) return p;   // its own new contact (the number is the head teacher's)
  if (managed) {
    const current = displayNameOf(managed);
    return { ...p, googleResourceName: managed.resourceName, googleCurrentName: current, ...(current === p.targetName
      ? { action: ACT.NONE, reason: 'ALREADY_CORRECT', detail: null }
      : { action: ACT.RENAME, reason: 'MANAGED', detail: 'A contact this LMS saved earlier; its name follows the registration.' }) };
  }
  // A contact this LMS saved for another person (e.g. a teacher on the head teacher's number) is never this person's.
  const found = (index.byPhone.get(p.phone) ?? []).filter((c) => { const k = c.clientData.find((d) => d.key === CLIENT_DATA_KEY)?.value; return !k || k === p.key; });
  if (!found.length) return { ...p, action: ACT.CREATE, reason: 'NEW_NUMBER', detail: null };
  if (found.length > 1) {
    return { ...p, action: ACT.REVIEW, reason: 'SEVERAL_CONTACTS', detail: `${found.length} of your contacts have this number: ${found.map(displayNameOf).map((n) => n || '(no name)').join(', ')}.` };
  }
  const c = found[0];
  const current = displayNameOf(c);
  const base = { ...p, googleResourceName: c.resourceName, googleCurrentName: current };
  if (current === p.targetName) return { ...base, action: ACT.NONE, reason: 'ALREADY_CORRECT', detail: null };
  if (isNameless(current)) return { ...base, action: ACT.RENAME, reason: 'NAMELESS', detail: 'Your contact with this number has no name.' };
  if (looksLikeConvention(current)) return { ...base, action: ACT.REVIEW, reason: 'OTHER_CONVENTION_NAME', detail: `Your contact is already named "${current}" (another school or role?).` };
  if (namesCompatible(current, p.fullName)) return { ...base, action: ACT.RENAME, reason: 'NAME_MATCHES', detail: null };
  return { ...base, action: ACT.REVIEW, reason: 'DIFFERENT_NAME', detail: `Your contact with this number is named "${current}".` };
}

export interface Counts {
  schools: number; headTeachers: number; teachers: number;
  /** People who come (also) from an LMS Teacher account (owner 2026-12-25). */
  lmsTeachers: number;
  create: number; rename: number; alreadyCorrect: number; review: number; skipped: number;
  duplicatesAvoided: number; googleContactsRead: number; schoolsWithChanges: number;
}

/** The key of a person the owner chose not to save (GoogleContactsSkip): two people can share a number, so the name too. */
export const skipKey = (p: { phone: string; schoolKey: string; label: string; fullName: string }) => `${p.phone}|${p.schoolKey}|${p.label}|${p.fullName}`;

/**
 * What automatic saving may do without the owner (PR 2): create a contact for a new number, and rename a contact this
 * LMS saved earlier that still carries an LMS-style name (the registration changed). Everything else waits for the owner.
 */
export function autoApplicable(p: Pick<Proposal, 'action' | 'reason' | 'googleCurrentName'>): boolean {
  if (p.action === ACT.CREATE) return p.reason === 'NEW_NUMBER' || p.reason === SHARED_WITH_HEAD_TEACHER;
  return p.action === ACT.RENAME && p.reason === 'MANAGED' && looksLikeConvention(p.googleCurrentName ?? '');
}

/** The whole proposal: every person classified, the review and skip entries, and the report's counts. */
export function propose(regs: RegistrationInput[], contacts: GooglePerson[], skips: ReadonlySet<string> = new Set()): { proposals: Proposal[]; counts: Counts } {
  const built = buildPeople(regs);
  const index = indexGoogle(contacts);
  let proposals = [...built.people.map((p) => classify(p, index)), ...built.others];
  // People the owner chose not to save: skipped, unless already correct.
  proposals = proposals.map((p) => (p.phone && p.action !== ACT.NONE && p.action !== ACT.SKIP && skips.has(skipKey(p))
    ? { ...p, action: ACT.SKIP, reason: 'OWNER_SKIPPED', detail: 'You chose not to save this person (Google Contacts → Not saved, to change it).' }
    : p));
  // One of the owner's contacts matched by two people of the LMS (it holds both numbers): never decide automatically.
  const byResource = new Map<string, number>();
  for (const p of proposals) if (p.googleResourceName && (p.action === 'RENAME' || p.action === 'NONE')) byResource.set(p.googleResourceName, (byResource.get(p.googleResourceName) ?? 0) + 1);
  proposals = proposals.map((p) => (p.googleResourceName && (byResource.get(p.googleResourceName) ?? 0) > 1 && (p.action === 'RENAME' || p.action === 'NONE')
    ? { ...p, action: ACT.REVIEW, reason: 'CONTACT_HAS_SEVERAL_PEOPLE', detail: `Your contact "${p.googleCurrentName}" holds the numbers of several people of the LMS.` }
    : p));
  const n = (a: Action) => proposals.filter((p) => p.action === a).length;
  const counts: Counts = {
    schools: regs.length,
    headTeachers: proposals.filter((p) => p.label === 'HT' && p.action !== 'SKIP').length,
    teachers: proposals.filter((p) => p.label === 'T' && p.action !== 'SKIP').length,
    lmsTeachers: proposals.filter((p) => p.sources.includes('LMS_TEACHER') && p.action !== 'SKIP').length,
    create: n('CREATE'), rename: n('RENAME'), alreadyCorrect: n('NONE'), review: n('REVIEW'), skipped: n('SKIP'),
    duplicatesAvoided: built.merged, googleContactsRead: contacts.length,
    schoolsWithChanges: new Set(proposals.filter((p) => p.action === 'CREATE' || p.action === 'RENAME').map((p) => p.schoolKey)).size,
  };
  return { proposals, counts };
}
