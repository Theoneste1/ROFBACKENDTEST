/**
 * Competitions (owner 2026-12-08): the school registration form's rules, ONE implementation for the public form
 * (POST /competitions/registrations) and an Administrator's correction (PATCH /admin/competitions/registrations/:id).
 * Pure (unit-tested); the frontend mirrors it. Problems are reported per field, keyed by dotted path
 * ("headTeacher.phone"), and every unknown field is refused (whitelist + forbidNonWhitelisted, as everywhere).
 *
 * The school itself (a directory school, or the proposed one with its place) and the bank names are checked by the
 * service against the database; this file checks their shape and, given the bank list, the account numbers.
 */
import { isEmail } from 'class-validator';

import { numberProblem, type BankOption } from '../banking/banking-rules.js';
import { normalisePhone } from '../schools/directory/school-contacts.js';

export const CONTACT_ROLES = ['TEACHER', 'HEAD_TEACHER', 'DEPUTY_HEAD_TEACHER', 'DIRECTOR_OF_STUDIES', 'OTHER'] as const;
export const SCHOOL_TYPES = ['PUBLIC', 'GOVERNMENT_AIDED', 'PRIVATE'] as const;
export const REGISTRATION_STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
export type SchoolType = (typeof SCHOOL_TYPES)[number];
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

export const MAX_COUNT = 5000;
export const MAX_TEXT = 2000;

export const MESSAGES = {
  nameLetters:  'Use letters only (no numbers or symbols).',
  firstName:    'Enter a first name.',
  lastName:     'Enter a last name.',
  nameLength:   'A name has at most 60 characters.',
  email:        'Enter a valid e-mail address, like name@example.com.',
  phone:        'Enter a Rwanda number like 0788123456, or an international number starting with +.',
  required:     'This field is required.',
  unknownField: "This field isn't accepted here. Refresh the page and try again (the app may have been updated).",
  roleOther:    'Say which role (2 to 60 characters).',
  role:         'Choose a role from the list.',
  schoolType:   'Choose the type of school.',
  school:       'Choose your school from the list, or enter it as a school that is not listed (not both).',
  schoolName:   'Enter the school name (3 to 120 characters).',
  schoolCode:   'A school code has exactly 6 digits.',
  place:        'Choose the province, district and sector from the lists.',
  cell:         'A cell name has at most 60 characters.',
  count:        `Enter a whole number from 0 to ${MAX_COUNT}.`,
  noStudents:   'Enter at least one student.',
  text:         `At most ${MAX_TEXT} characters.`,
  bankBoth:     'Give both the bank and the account number, or neither.',
  bankName:     'Choose a bank from the list.',
  uuid:         'Choose an item from the list (the reference sent is not valid).',
  reason:       'Give a reason (3 to 500 characters).',
  useRecord:    'Our records have no primary teacher for this school now. Enter the coordinating teacher\'s details.',
  recordListed: 'Our records can only be used for a school chosen from the list.',
  recordPhone:  'Our records have no phone number for this teacher: enter one.',
} as const;

export type FieldErrors = Record<string, string>;

export interface Person { firstName: string; lastName: string; email: string; phone: string }
export interface Contact extends Person { role: ContactRole; roleOther: string | null }
/** `userId`: the LMS teacher account the details came from ("Use our records"), or null when typed. */
export interface Coordinator extends Person { testDeliveryEmail: string; userId?: string | null }
/**
 * "Use our records" (owner 2026-12-08): the coordinator is the chosen directory school's PRIMARY teacher; the server
 * reads the name, e-mail and phone from the account (never sent to the browser). The form may add a phone (when the
 * account has none) and another e-mail for the tests (else the teacher's own).
 */
export interface CoordinatorFromRecord { fromRecord: true; phone: string | null; testDeliveryEmail: string | null }
/** The public form's input before the server fills a coordinator "from our records". */
export type PublicRegistrationInput = Omit<RegistrationInput, 'coordinator'> & { coordinator: Coordinator | CoordinatorFromRecord };
export interface Bank { bankName: string; accountNumber: string }
export interface Counts { primaryP5P6: number; juniorS1S3: number; seniorS4S5: number }
export interface NotListedSchool { name: string; code: string; province: string; district: string; sector: string; cell: string | null }
export type SchoolChoice = { schoolId: string } | { notListed: NotListedSchool };

/** The registration as validated (normalised values). */
export interface RegistrationInput {
  editionId: string;
  contact: Contact;
  school: SchoolChoice;
  schoolType: SchoolType;
  headTeacher: Person;
  coordinator: Coordinator;
  schoolBank: Bank | null;
  coordinatorBank: Bank | null;
  studentCounts: Counts;
  comments: string | null;
  additionalInfo: string | null;
}

/** An Administrator's correction: any section except the edition and the school, with a reason. */
export type CorrectionInput = Partial<Omit<RegistrationInput, 'editionId' | 'school'>> & { reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_CHARS = /^[\p{L}\p{M} '’\-.]+$/u;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Trim, collapse inner spaces, Unicode NFC. */
export function cleanName(v: string): string {
  return v.normalize('NFC').trim().replace(/\s+/g, ' ');
}

/** Why a name is refused (null: fine). */
export function nameProblem(v: unknown, missing: string): string | null {
  if (typeof v !== 'string' || !cleanName(v)) return missing;
  const n = cleanName(v);
  if (n.length > 60) return MESSAGES.nameLength;
  if (!NAME_CHARS.test(n) || !/\p{L}/u.test(n)) return MESSAGES.nameLetters;
  return null;
}

export function cleanEmail(v: string): string {
  return v.trim().toLowerCase();
}

export function emailProblem(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return MESSAGES.email;
  const e = cleanEmail(v);
  return e.length <= 254 && !/\s/.test(e) && isEmail(e, { require_tld: true }) ? null : MESSAGES.email;
}

/** Free text: trimmed, control characters removed (line breaks and tabs kept); empty → null. */
export function cleanText(v: string): string | null {
  const t = v.replace(CONTROL, '').trim();
  return t ? t : null;
}

/** An account number as compared with the bank's rule: spaces and hyphens removed. */
export const cleanAccountNumber = (v: string) => v.replace(/[\s-]+/g, '');

/** Collects field problems while reading a body. */
class Reader {
  readonly errors: FieldErrors = {};
  fail(path: string, message: string) { if (!(path in this.errors)) this.errors[path] = message; }

  /** Refuse fields outside `allowed`. */
  only(obj: Record<string, unknown>, allowed: readonly string[], prefix: string) {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) this.fail(prefix ? `${prefix}.${k}` : k, MESSAGES.unknownField);
  }

  name(obj: Record<string, unknown>, key: string, path: string, missing: string): string {
    const p = nameProblem(obj[key], missing);
    if (p) { this.fail(`${path}.${key}`, p); return ''; }
    return cleanName(obj[key] as string);
  }

  email(obj: Record<string, unknown>, key: string, path: string): string {
    const p = emailProblem(obj[key]);
    if (p) { this.fail(`${path}.${key}`, p); return ''; }
    return cleanEmail(obj[key] as string);
  }

  phone(obj: Record<string, unknown>, key: string, path: string): string {
    const v = obj[key];
    const n = typeof v === 'string' ? normalisePhone(v.trim()) : null;
    if (!n) { this.fail(`${path}.${key}`, MESSAGES.phone); return ''; }
    return n;
  }

  section(body: Record<string, unknown>, key: string): Record<string, unknown> | null {
    const v = body[key];
    if (!isObject(v)) { this.fail(key, MESSAGES.required); return null; }
    return v;
  }

  person(body: Record<string, unknown>, key: string, extra: readonly string[] = []): (Person & { obj: Record<string, unknown> }) | null {
    const o = this.section(body, key);
    if (!o) return null;
    this.only(o, ['firstName', 'lastName', 'email', 'phone', ...extra], key);
    return {
      obj: o,
      firstName: this.name(o, 'firstName', key, MESSAGES.firstName),
      lastName: this.name(o, 'lastName', key, MESSAGES.lastName),
      email: this.email(o, 'email', key),
      phone: this.phone(o, 'phone', key),
    };
  }

  contact(body: Record<string, unknown>): Contact | null {
    const p = this.person(body, 'contact', ['role', 'roleOther']);
    if (!p) return null;
    const { obj, ...person } = p;
    const role = obj.role;
    if (typeof role !== 'string' || !(CONTACT_ROLES as readonly string[]).includes(role)) this.fail('contact.role', MESSAGES.role);
    let roleOther: string | null = null;
    if (role === 'OTHER') {
      const r = typeof obj.roleOther === 'string' ? cleanName(obj.roleOther) : '';
      if (r.length < 2 || r.length > 60) this.fail('contact.roleOther', MESSAGES.roleOther);
      else roleOther = r;
    } else if (obj.roleOther !== undefined && obj.roleOther !== null && obj.roleOther !== '') {
      this.fail('contact.roleOther', MESSAGES.unknownField);
    }
    return { ...person, role: role as ContactRole, roleOther };
  }

  /** The public form's coordinator: typed details, or `{ useSchoolRecord: true, phone?, testDeliveryEmail? }`. */
  coordinatorOrRecord(body: Record<string, unknown>): Coordinator | CoordinatorFromRecord | null {
    const o = body.coordinator;
    if (!isObject(o) || o.useSchoolRecord === undefined) return this.coordinator(body);
    this.only(o, ['useSchoolRecord', 'phone', 'testDeliveryEmail'], 'coordinator');
    if (o.useSchoolRecord !== true) this.fail('coordinator.useSchoolRecord', MESSAGES.unknownField);
    const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    const phone = blank(o.phone) ? null : this.phone(o, 'phone', 'coordinator');
    const testDeliveryEmail = blank(o.testDeliveryEmail) ? null : this.email(o, 'testDeliveryEmail', 'coordinator');
    return { fromRecord: true, phone: phone || null, testDeliveryEmail: testDeliveryEmail || null };
  }

  coordinator(body: Record<string, unknown>): Coordinator | null {
    const p = this.person(body, 'coordinator', ['testDeliveryEmail']);
    if (!p) return null;
    const { obj, ...person } = p;
    return { ...person, testDeliveryEmail: this.email(obj, 'testDeliveryEmail', 'coordinator') };
  }

  headTeacher(body: Record<string, unknown>): Person | null {
    const p = this.person(body, 'headTeacher');
    if (!p) return null;
    const { obj: _obj, ...person } = p;
    return person;
  }

  schoolType(body: Record<string, unknown>): SchoolType {
    const v = body.schoolType;
    if (typeof v !== 'string' || !(SCHOOL_TYPES as readonly string[]).includes(v)) this.fail('schoolType', MESSAGES.schoolType);
    return v as SchoolType;
  }

  school(body: Record<string, unknown>): SchoolChoice | null {
    const o = this.section(body, 'school');
    if (!o) return null;
    const hasId = o.schoolId !== undefined;
    const hasNew = o.notListed !== undefined;
    this.only(o, ['schoolId', 'notListed'], 'school');
    if (hasId === hasNew) { this.fail('school', MESSAGES.school); return null; }
    if (hasId) {
      if (typeof o.schoolId !== 'string' || !UUID.test(o.schoolId)) { this.fail('school.schoolId', MESSAGES.uuid); return null; }
      return { schoolId: o.schoolId.toLowerCase() };
    }
    const n = o.notListed;
    if (!isObject(n)) { this.fail('school.notListed', MESSAGES.required); return null; }
    this.only(n, ['name', 'code', 'province', 'district', 'sector', 'cell'], 'school.notListed');
    const name = typeof n.name === 'string' ? n.name.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
    if (name.length < 3 || name.length > 120) this.fail('school.notListed.name', MESSAGES.schoolName);
    const code = typeof n.code === 'string' ? n.code.trim() : '';
    if (!/^\d{6}$/.test(code)) this.fail('school.notListed.code', MESSAGES.schoolCode);
    const place = (k: string) => {
      const v = typeof n[k] === 'string' ? (n[k] as string).trim() : '';
      if (!v || v.length > 100) this.fail(`school.notListed.${k}`, MESSAGES.place);
      return v;
    };
    const province = place('province'), district = place('district'), sector = place('sector');
    let cell: string | null = null;
    if (n.cell !== undefined && n.cell !== null) {
      if (typeof n.cell !== 'string' || n.cell.trim().length > 60) this.fail('school.notListed.cell', MESSAGES.cell);
      else cell = n.cell.trim().replace(/\s+/g, ' ') || null;
    }
    return { notListed: { name, code, province, district, sector, cell } };
  }

  /** A bank object, or null when absent (undefined / null). Its bank name and number are checked against the list. */
  bank(body: Record<string, unknown>, key: string, banks: readonly BankOption[]): Bank | null {
    const v = body[key];
    if (v === undefined || v === null) return null;
    if (!isObject(v)) { this.fail(key, MESSAGES.bankBoth); return null; }
    this.only(v, ['bankName', 'accountNumber'], key);
    const name = typeof v.bankName === 'string' ? v.bankName.trim().replace(/\s+/g, ' ') : '';
    const number = typeof v.accountNumber === 'string' ? cleanAccountNumber(v.accountNumber) : '';
    if (!name && !number) return null;
    if (!name) { this.fail(`${key}.bankName`, MESSAGES.bankBoth); return null; }
    if (!number) { this.fail(`${key}.accountNumber`, MESSAGES.bankBoth); return null; }
    const bank = banks.find((b) => b.active && b.name.toLowerCase() === name.toLowerCase());
    if (!bank) { this.fail(`${key}.bankName`, MESSAGES.bankName); return null; }
    const problem = numberProblem(bank, number);
    if (problem) { this.fail(`${key}.accountNumber`, problem); return null; }
    return { bankName: bank.name, accountNumber: number };
  }

  counts(body: Record<string, unknown>): Counts | null {
    const o = this.section(body, 'studentCounts');
    if (!o) return null;
    this.only(o, ['primaryP5P6', 'juniorS1S3', 'seniorS4S5'], 'studentCounts');
    const read = (k: keyof Counts) => {
      const v = o[k];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_COUNT) { this.fail(`studentCounts.${k}`, MESSAGES.count); return -1; }
      return v;
    };
    const c = { primaryP5P6: read('primaryP5P6'), juniorS1S3: read('juniorS1S3'), seniorS4S5: read('seniorS4S5') };
    if (c.primaryP5P6 < 0 || c.juniorS1S3 < 0 || c.seniorS4S5 < 0) return null;
    if (c.primaryP5P6 + c.juniorS1S3 + c.seniorS4S5 === 0) { this.fail('studentCounts', MESSAGES.noStudents); return null; }
    return c;
  }

  text(body: Record<string, unknown>, key: string): string | null {
    const v = body[key];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') { this.fail(key, MESSAGES.text); return null; }
    const t = cleanText(v);
    if (t && t.length > MAX_TEXT) { this.fail(key, MESSAGES.text); return null; }
    return t;
  }
}

const REGISTRATION_KEYS = [
  'editionId', 'contact', 'school', 'schoolType', 'headTeacher', 'coordinator', 'schoolBank', 'coordinatorBank',
  'studentCounts', 'comments', 'additionalInfo',
] as const;

/** The public form: every field checked; `errors` empty means `value` is complete and normalised. */
export function readRegistration(body: unknown, banks: readonly BankOption[]): { value: PublicRegistrationInput | null; errors: FieldErrors } {
  const r = new Reader();
  if (!isObject(body)) { r.fail('body', MESSAGES.required); return { value: null, errors: r.errors }; }
  r.only(body, REGISTRATION_KEYS, '');
  const editionId = typeof body.editionId === 'string' && UUID.test(body.editionId) ? body.editionId.toLowerCase() : '';
  if (!editionId) r.fail('editionId', MESSAGES.uuid);
  const value: PublicRegistrationInput = {
    editionId,
    contact: r.contact(body)!,
    school: r.school(body)!,
    schoolType: r.schoolType(body),
    headTeacher: r.headTeacher(body)!,
    coordinator: r.coordinatorOrRecord(body)!,
    schoolBank: r.bank(body, 'schoolBank', banks),
    coordinatorBank: r.bank(body, 'coordinatorBank', banks),
    studentCounts: r.counts(body)!,
    comments: r.text(body, 'comments'),
    additionalInfo: r.text(body, 'additionalInfo'),
  };
  return Object.keys(r.errors).length ? { value: null, errors: r.errors } : { value, errors: {} };
}

const CORRECTION_KEYS = ['reason', 'contact', 'schoolType', 'headTeacher', 'coordinator', 'schoolBank', 'coordinatorBank', 'studentCounts', 'comments', 'additionalInfo'] as const;

/** An Administrator's correction: the sections given are checked exactly as on the public form; a reason is required. */
export function readCorrection(body: unknown, banks: readonly BankOption[]): { value: CorrectionInput | null; errors: FieldErrors } {
  const r = new Reader();
  if (!isObject(body)) { r.fail('body', MESSAGES.required); return { value: null, errors: r.errors }; }
  r.only(body, CORRECTION_KEYS, '');
  const reason = typeof body.reason === 'string' ? cleanText(body.reason) ?? '' : '';
  if (reason.length < 3 || reason.length > 500) r.fail('reason', MESSAGES.reason);
  const value: CorrectionInput = { reason };
  if ('contact' in body) value.contact = r.contact(body)!;
  if ('schoolType' in body) value.schoolType = r.schoolType(body);
  if ('headTeacher' in body) value.headTeacher = r.headTeacher(body)!;
  if ('coordinator' in body) value.coordinator = r.coordinator(body)!;
  if ('schoolBank' in body) value.schoolBank = r.bank(body, 'schoolBank', banks);
  if ('coordinatorBank' in body) value.coordinatorBank = r.bank(body, 'coordinatorBank', banks);
  if ('studentCounts' in body) value.studentCounts = r.counts(body)!;
  if ('comments' in body) value.comments = r.text(body, 'comments');
  if ('additionalInfo' in body) value.additionalInfo = r.text(body, 'additionalInfo');
  return Object.keys(r.errors).length ? { value: null, errors: r.errors } : { value, errors: {} };
}

// ── Flags, references, school keys ─────────────────────────────────────────────

export type RegistrationFlag = 'SCHOOL_NOT_LISTED' | 'LEVEL_MISMATCH' | 'SAME_PERSON_CONTACTS';
export const FILTERABLE_FLAGS = ['SCHOOL_NOT_LISTED', 'LEVEL_MISMATCH'] as const;

/** The directory's education level for each counted group: P4–P6 primary (PR), S1–S3 O-level (OL), S4–S5 A-level (AL). */
export const COUNT_LEVELS: Readonly<Record<keyof Counts, string>> = { primaryP5P6: 'PR', juniorS1S3: 'OL', seniorS4S5: 'AL' };

/** LEVEL_MISMATCH: a count above 0 for a level the directory school does not list (only when its levels are known). */
export function levelMismatch(counts: Counts, levels: readonly string[] | null): boolean {
  if (!levels || levels.length === 0) return false;
  return (Object.keys(COUNT_LEVELS) as (keyof Counts)[]).some((k) => counts[k] > 0 && !levels.includes(COUNT_LEVELS[k]));
}

export function registrationFlags(r: {
  schoolId: string | null; counts: Counts; levels: readonly string[] | null;
  headTeacher: { email: string; phone: string }; coordinator: { email: string; phone: string };
}): RegistrationFlag[] {
  const flags: RegistrationFlag[] = [];
  if (!r.schoolId) flags.push('SCHOOL_NOT_LISTED');
  // Owner 2026-12-08: no LEVEL_MISMATCH flag — a school may teach levels the directory does not list.
  if (r.headTeacher.email === r.coordinator.email || r.headTeacher.phone === r.coordinator.phone) flags.push('SAME_PERSON_CONTACTS');
  return flags;
}

/** ROC<yy>-<6-digit sequence>: ROC27-000123. */
export function registrationReference(year: number, sequence: number): string {
  return `ROC${String(year % 100).padStart(2, '0')}-${String(sequence).padStart(6, '0')}`;
}

export const schoolKeyOf = (school: { schoolId: string } | { code: string }) =>
  'schoolId' in school ? `id:${school.schoolId}` : `code:${school.code}`;

/** Status changes: any status to any other; a reason (3–500) unless the new status is UNDER_REVIEW or APPROVED. */
export function statusChangeProblem(from: RegistrationStatus, to: RegistrationStatus, reason: string | null): FieldErrors | null {
  if (from === to) return { toStatus: 'The registration already has this status.' };
  const needs = to !== 'UNDER_REVIEW' && to !== 'APPROVED';
  if (needs && (!reason || reason.length < 3)) return { reason: MESSAGES.reason };
  if (reason && (reason.length < 3 || reason.length > 500)) return { reason: MESSAGES.reason };
  return null;
}

// ── Editions ───────────────────────────────────────────────────────────────────

export type RegistrationState = 'OPEN' | 'NOT_YET_OPEN' | 'CLOSED';

export function registrationState(
  e: { status: string; registrationOpensAt: Date; registrationClosesAt: Date }, now: Date = new Date(),
): RegistrationState {
  if (e.status !== 'OPEN') return 'CLOSED';
  if (now < e.registrationOpensAt) return 'NOT_YET_OPEN';
  if (now >= e.registrationClosesAt) return 'CLOSED';
  return 'OPEN';
}

const kigaliDate = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Kigali', day: 'numeric', month: 'long', year: 'numeric' }).format(d);

/** The notice shown with the edition (null while registration is open). */
export function editionMessage(
  e: { name: string; status: string; registrationOpensAt: Date; registrationClosesAt: Date; closedMessage: string | null }, now: Date = new Date(),
): string | null {
  const state = registrationState(e, now);
  if (state === 'OPEN') return null;
  if (state === 'NOT_YET_OPEN') return `Registration for ${e.name} opens on ${kigaliDate(e.registrationOpensAt)}.`;
  return e.closedMessage?.trim() || `Registration for ${e.name} is closed.`;
}

/** Canonical JSON (sorted keys): the same body always gives the same hash, whatever the key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

// ─── Confirmation e-mail (owner 2026-12-08) ──────────────────────────────────

export interface ConfirmationFacts {
  schoolName: string; editionName: string; reference: string; coordinatorName: string;
  counts: { primaryP5P6: number; juniorS1S3: number; seniorS4S5: number };
  testDeliveryEmail: string;
  /** The edition's competition day, when the administrators have set it. */
  competitionDate: Date | null;
  /** The edition's information for registered schools, when set. */
  schoolInformation: string | null;
  /** The LMS address for the resource links (APP_URL, or the official site); null leaves the links out. */
  siteUrl: string | null;
  /** Owner 2026-12-08: a Teacher account was just created for the coordinator (an invitation e-mail follows). */
  coordinatorAccountCreated?: boolean;
}

const RESOURCE_LINKS = [['Primary School', 'primary'], ['Juniors', 'juniors'], ['Seniors', 'seniors']] as const;
/** The confirmation e-mail's button: the public library (its category tabs lead to Juniors and Seniors). */
export const RESOURCES_LINK = '/competitions/resources/primary';
const DAY_MS = 24 * 60 * 60 * 1000;

/** "14 March 2027" in Kigali time. */
export function kigaliDay(d: Date): string {
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Kigali' });
}

/**
 * The confirmation to the school's contact and the coordinating teacher. Owner 2026-12-08: the tests are e-mailed
 * 2 days before the competition (not after registering); the e-mail gives the competition information and the public
 * resource links (as on the home page), and asks the school to share the resources with its students.
 */
export function confirmationEmail(f: ConfirmationFacts): { title: string; body: string } {
  const c = f.counts;
  const lines = [
    `Thank you. ${f.schoolName} is registered for ${f.editionName}.`,
    '',
    `Reference: ${f.reference}`,
    `School: ${f.schoolName}`,
    `Coordinating teacher: ${f.coordinatorName}`,
    `Students (estimated): P4–P6 ${c.primaryP5P6}, S1–S3 ${c.juniorS1S3}, S4–S5 ${c.seniorS4S5} (total ${c.primaryP5P6 + c.juniorS1S3 + c.seniorS4S5})`,
    '',
    'About the competition',
    'Subjects: Mathematics, Physics and Computing.',
    ...(f.competitionDate ? [`Competition date: ${kigaliDay(f.competitionDate)}.`] : []),
    f.competitionDate
      ? `The competition tests will be e-mailed to ${f.testDeliveryEmail} 2 days before the competition, on ${kigaliDay(new Date(f.competitionDate.getTime() - 2 * DAY_MS))}.`
      : `The competition tests will be e-mailed to ${f.testDeliveryEmail} 2 days before the competition.`,
    ...(f.schoolInformation?.trim() ? ['', f.schoolInformation.trim()] : []),
    ...(f.coordinatorAccountCreated
      ? ['', `${f.coordinatorName} now has a teacher account for ${f.schoolName} on the ROF learning platform. Look for the e-mail "Activate your account" to choose a password.`]
      : []),
  ];
  if (f.siteUrl) {
    const site = f.siteUrl.replace(/\/+$/, '');
    lines.push(
      '',
      'Competition resources (model questions and past papers). Please share them with your students:',
      ...RESOURCE_LINKS.map(([label, slug]) => `- ${label}: ${site}/competitions/resources/${slug}`),
    );
  }
  lines.push('', 'Keep this reference. To change any detail, contact the Rwanda Olympiad Foundation and give the reference.');
  return { title: `Registration received: ${f.editionName} (${f.reference})`, body: lines.join('\n') };
}
