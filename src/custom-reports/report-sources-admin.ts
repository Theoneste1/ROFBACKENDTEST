/**
 * Report sources for Administrators (owner 2026-11-25: "reports with any data"): schools, learning, applications and
 * administration data, each from its own table. Scope "admin": only Administrators and the Super Admin may use them
 * (banking information: the Super Admin only). Personal data are protected fields (see report-sources.ts).
 *
 * Every field is built by `pathField`: a column of the source's table, or of a related one along a path
 * (e.g. ['student', 'school', 'name']), with its type's filters (text: is / is not / contains / empty; list: is / is
 * not / any of; date and number: from / to; yes-no: is) and sorting.
 */
import {
  AccountStatus, ActivityType, CoachEducationLevel, CompetitionContactRole, CompetitionRegistrationStatus, CompetitionSchoolType, CourseEnrollmentStatus, CourseStatus, Gender, GradeLevel, MembershipSource, MentorRequestStatus, Role,
  SchoolAccommodation, SchoolSource,
  SubmissionStatus, SubscriberKind, SubscriberSource, SubscriberStatus, TeacherApplicationStatus, TestSubmissionStatus,
} from '../generated/prisma/enums.js';
import { bankingSummary } from '../banking/banking-rules.js';
import type { FieldDef, FieldType, FilterOp, SourceDef } from './report-sources.js';
import { personNameWhere } from './report-names.js';
import { toMarks } from '../test-management/marks.js';

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);
const asDate = (v: unknown): Date | null => {
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
const asNumber = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};
const ins = { mode: 'insensitive' as const };
/** Matches no row, on any table (Prisma: an empty OR is false). */
const NONE = { OR: [] };
const ALL = {};

/** { a: { b: { c: leaf } } } for the path ['a', 'b', 'c']. */
const nest = (path: readonly string[], leaf: unknown): object =>
  path.slice(0, -1).reduceRight<object>((acc, k) => ({ [k]: acc }), { [path[path.length - 1]]: leaf });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a row of any source's table
const read = (r: any, path: readonly string[]): unknown => path.reduce((o, k) => (o == null ? null : o[k]), r);

interface PathOpts {
  key: string;
  label: string;
  path: readonly string[];
  type: Exclude<FieldType, 'list'>;
  values?: readonly string[];
  /** The column itself may be empty (NULL). */
  nullable?: boolean;
  /**
   * The first `via` segments of the path are an optional relation (e.g. 2 for ['student', 'school', 'name']: a student
   * may have no school). "Is empty" then also matches rows without it; sorting puts them last only when the column
   * itself may be empty (the database refuses that on a required column).
   */
  via?: number;
  /** Not filterable / not sortable (e.g. a computed value). */
  filterable?: boolean;
  sortable?: boolean;
  protected?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a row of any source's table
  display?: (r: any) => string | number | boolean | Date | null;
}

function pathField(o: PathOpts): FieldDef {
  const { path } = o;
  // "Is empty": the optional relation is absent, or the column is empty (NULL, or '' for text).
  const empties: object[] = [];
  const present: object[] = [];
  if (o.via) { empties.push(nest(path.slice(0, o.via), { is: null })); present.push(nest(path.slice(0, o.via), { isNot: null })); }
  if (o.nullable) { empties.push(nest(path, null)); present.push({ NOT: nest(path, null) }); }
  if (o.type === 'text') { empties.push(nest(path, '')); present.push({ NOT: nest(path, '') }); }
  const emptyWhere = empties.length ? { OR: empties } : NONE;
  const notEmptyWhere = present.length ? { AND: present } : ALL;
  const where = (op: FilterOp, v: unknown): object | null => {
    if (op === 'isEmpty') return emptyWhere;
    if (op === 'isNotEmpty') return notEmptyWhere;
    switch (o.type) {
      case 'text': {
        const s = String(v ?? '');
        if (op === 'eq') return nest(path, { equals: s, ...ins });
        if (op === 'neq') return { NOT: nest(path, { equals: s, ...ins }) };
        if (op === 'contains') return nest(path, { contains: s, ...ins });
        return null;
      }
      case 'enum': {
        const list = asList(v).filter((x) => o.values!.includes(x));
        if (op === 'eq') return list[0] ? nest(path, list[0]) : null;
        if (op === 'neq') return list[0] ? { NOT: nest(path, list[0]) } : null;
        if (op === 'in') return list.length ? nest(path, { in: list }) : null;
        return null;
      }
      case 'date': {
        const d = asDate(v);
        if (op === 'gte') return d ? nest(path, { gte: d }) : null;
        if (op === 'lte') return d ? nest(path, { lte: d }) : null;
        return null;
      }
      case 'number': {
        const n = asNumber(v);
        if (op === 'eq') return n !== null ? nest(path, n) : null;
        if (op === 'gte') return n !== null ? nest(path, { gte: n }) : null;
        if (op === 'lte') return n !== null ? nest(path, { lte: n }) : null;
        return null;
      }
      case 'boolean':
        return op === 'eq' && (v === true || v === false || v === 'true' || v === 'false') ? nest(path, v === true || v === 'true') : null;
    }
    return null;
  };
  return {
    key: o.key, label: o.label, type: o.type, values: o.values, protected: o.protected,
    value: (r) => (o.display ? o.display(r) : (read(r, path) as string | number | boolean | Date | null) ?? null),
    ...(o.filterable !== false && { where }),
    // Empty last only where the column itself may be empty (the database refuses it on a required column).
    ...(o.sortable !== false && { orderBy: (dir: 'asc' | 'desc') => [nest(path, o.nullable ? { sort: dir, nulls: 'last' } : dir)] }),
  };
}

const vals = (e: Record<string, string>) => Object.values(e);
const text = (key: string, label: string, path: readonly string[], nullable = false, via?: number) => pathField({ key, label, path, type: 'text', nullable, via });
const date = (key: string, label: string, path: readonly string[], nullable = false) => pathField({ key, label, path, type: 'date', nullable });
const num = (key: string, label: string, path: readonly string[], nullable = false, via?: number) => pathField({ key, label, path, type: 'number', nullable, via });
const choice = (key: string, label: string, path: readonly string[], values: readonly string[], nullable = false) => pathField({ key, label, path, type: 'enum', values, nullable });
const yesNo = (key: string, label: string, path: readonly string[]) => pathField({ key, label, path, type: 'boolean' });
/** A person (student, applicant, account) along `rel`: full name (sorted by last name), e-mail. */
const personFields = (rel: string, who: string) => {
  const name = pathField({ key: `${rel}Name`, label: `${who} name`, path: [rel, 'lastName'], type: 'text', display: (r) => (r[rel] ? `${r[rel].firstName} ${r[rel].lastName}`.trim() : null) });
  const base = name.where!;
  // A full name: every word in the first or last name, any order (owner 2027-01-01); empty checks as before.
  const where = (op: FilterOp, v: unknown): object | null =>
    op === 'contains' || op === 'eq' ? { [rel]: personNameWhere(v) } : op === 'neq' ? { NOT: { [rel]: personNameWhere(v) } } : base(op, v);
  return [{ ...name, where }, text(`${rel}Email`, `${who} e-mail`, [rel, 'email'])];
};
const PERSON = { select: { firstName: true, lastName: true, email: true, role: true, school: { select: { name: true, district: true } } } };
const admin = (d: Omit<SourceDef, 'scope'>): SourceDef => ({ ...d, scope: 'admin' });

// ─── Connected records (owner 2026-11-30: "all the data they have + the ones connected to them") ──────────────────────

const joined = (xs: ReadonlyArray<string | null | undefined>) => [...new Set(xs.filter((x): x is string => !!x))].join(', ') || null;
const fullName = (p: { firstName: string; lastName: string } | null | undefined) => (p ? `${p.firstName} ${p.lastName}`.trim() || null : null);
/** "is" / "contains" on a text column; null when the operator does not apply. */
const textCond = (op: FilterOp, v: unknown): object | null => {
  const s = String(v ?? '');
  return op === 'eq' ? { equals: s, ...ins } : op === 'contains' ? { contains: s, ...ins } : null;
};
/** "contains" on a person's first or last name ("is" works as "contains": a full name never matches one column). */
const nameCond = (op: FilterOp, v: unknown): object | null => (op === 'contains' || op === 'eq' ? personNameWhere(v) : null);

/**
 * Records connected through a to-many relation `rel` (path to it: `at`), shown as one joined list (`display`):
 * "contains" / "is" on one of them (`match`), none / some for "is empty" / "is not empty". `active`: which records count.
 */
function related(o: {
  key: string; label: string; at?: readonly string[]; rel: string; active?: object; protected?: boolean; staffOnly?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a row of any source's table
  display: (r: any) => string | null; match?: (op: FilterOp, v: unknown) => object | null;
}): FieldDef {
  const at = o.at ?? [];
  const active = o.active ?? {};
  const wrap = (cond: object) => (at.length ? nest(at, cond) : cond);
  return {
    key: o.key, label: o.label, type: 'text', value: o.display, protected: o.protected, staffOnly: o.staffOnly,
    where: (op, v) => {
      if (op === 'isEmpty') return wrap({ [o.rel]: { none: active } });
      if (op === 'isNotEmpty') return wrap({ [o.rel]: { some: active } });
      const m = o.match?.(op, v);
      return m ? wrap({ [o.rel]: { some: { ...active, ...m } } }) : null;
    },
  };
}
/** A number counted from connected records (display only). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a row of any source's table
const counted = (key: string, label: string, value: (r: any) => number | null): FieldDef => ({ key, label, type: 'number', value });

/** The student of a row (test results, assignment grades, enrolments): who they are and their school. */
const STUDENT = {
  select: {
    firstName: true, lastName: true, email: true, username: true, role: true, gender: true, gradeLevel: true, division: { select: { name: true } },
    school: { select: { name: true, code: true, province: true, district: true, sector: true } },
  },
};
/**
 * A test result's camp (owner 2027-01-01: "the list of all campers and their final marks, and the camp they attended"):
 * the student's published camp invitations — the camp and the student's answer.
 */
const CAMP_ANSWER: Record<string, string> = { PENDING: 'No answer yet', ATTENDING: 'Coming', DECLINED: 'Not coming' };
const PUBLISHED_CAMPS = { status: 'PUBLISHED' } as const;
const STUDENT_WITH_CAMPS = {
  select: {
    ...STUDENT.select,
    campInvitations: { where: PUBLISHED_CAMPS, orderBy: { createdAt: 'desc' as const }, select: { response: true, camp: { select: { campName: true } }, discipline: { select: { name: true } } } },
  },
};
type CampInvite = { response: string; camp: { campName: string }; discipline?: { name: string } | null };
type CampRow = { student?: { campInvitations?: CampInvite[] } | null };
/** "December Camp 2026 - Physics": every camp shares the name, the subject tells them apart. */
const campOf = (i: CampInvite) => (i.discipline?.name ? `${i.camp.campName} - ${i.discipline.name}` : i.camp.campName);
const campFields = (): FieldDef[] => [
  related({ key: 'camp', label: 'Camp', at: ['student'], rel: 'campInvitations', active: PUBLISHED_CAMPS,
    display: (r: CampRow) => joined((r.student?.campInvitations ?? []).map(campOf)),
    // The camp's name or its subject ("Physics" finds the Physics camp).
    match: (op, v) => { const c = textCond(op === 'eq' ? 'contains' : op, v); return c ? { OR: [{ camp: { campName: c } }, { discipline: { name: c } }] } : null; } }),
  related({ key: 'campAnswer', label: 'Camp answer', at: ['student'], rel: 'campInvitations', active: PUBLISHED_CAMPS,
    display: (r: CampRow) => joined((r.student?.campInvitations ?? []).map((i) => `${campOf(i)}: ${CAMP_ANSWER[i.response] ?? i.response}`)) }),
];
/** The student's details beyond name, e-mail, school and district (each source adds those it lacks). */
const studentDetails = () => [
  text('studentUsername', 'Student username', ['student', 'username']),
  choice('studentGender', 'Student gender', ['student', 'gender'], vals(Gender), true),
  choice('studentClass', 'Class', ['student', 'gradeLevel'], vals(GradeLevel), true),
  text('studentLevel', 'Olympiad level', ['student', 'division', 'name'], false, 2),
  text('schoolCode', 'School code', ['student', 'school', 'code'], true, 2),
  text('schoolProvince', 'School province', ['student', 'school', 'province'], true, 2),
  text('schoolSector', 'School sector', ['student', 'school', 'sector'], true, 2),
];

/** Suspected to Cheat / Coming to Camp of a submitted paper (SubmissionFlag; no row = Not assessed / Not decided). */
const CHEATING = ['NOT_ASSESSED', 'YES', 'NO'] as const;
const CAMP = ['NOT_DECIDED', 'YES', 'NO'] as const;
export const FLAGS_SELECT = { select: { suspectedCheating: true, cheatingNote: true, cheatingAt: true, comingToCamp: true, campAt: true } };
function flagChoice(key: string, label: string, column: 'suspectedCheating' | 'comingToCamp', values: readonly string[]): FieldDef {
  const unset = values[0];
  const match = (list: string[]) => {
    const is = { flags: { is: { [column]: { in: list } } } };
    return list.includes(unset) ? { OR: [{ flags: { is: null } }, is] } : is;
  };
  return {
    key, label, type: 'enum', values, staffOnly: true,
    value: (r) => r.flags?.[column] ?? unset,
    where: (op, v) => {
      const list = asList(v).filter((x) => values.includes(x));
      if (op === 'eq') return list[0] ? match([list[0]]) : null;
      if (op === 'neq') return list[0] ? { NOT: match([list[0]]) } : null;
      if (op === 'in') return list.length ? match(list) : null;
      if (op === 'isEmpty') return NONE;   // never empty: no record = the default
      if (op === 'isNotEmpty') return ALL;
      return null;
    },
    orderBy: (dir) => [{ flags: { [column]: dir } }],
  };
}
/** The flags of a submitted paper (staff only; the cheating note is also personal data: the Super Admin only). */
export const flagFields = (): FieldDef[] => [
  flagChoice('suspectedCheating', 'Suspected to Cheat', 'suspectedCheating', CHEATING),
  { ...pathField({ key: 'cheatingNote', label: 'Suspected to Cheat note', path: ['flags', 'cheatingNote'], type: 'text', nullable: true, via: 1, protected: true }), staffOnly: true },
  { ...pathField({ key: 'cheatingDecidedAt', label: 'Suspected to Cheat decided on', path: ['flags', 'cheatingAt'], type: 'date', nullable: true, via: 1 }), staffOnly: true },
  flagChoice('comingToCamp', 'Coming to Camp', 'comingToCamp', CAMP),
  { ...pathField({ key: 'campDecidedAt', label: 'Coming to Camp decided on', path: ['flags', 'campAt'], type: 'date', nullable: true, via: 1 }), staffOnly: true },
];

/** A bank detail of the person along `rel` (protected: the Super Admin only; in full, owner 2026-11-30). */
const bankOf = (rel: string, who: string) => ([
  ['personalAccountName', 'personal account name'], ['personalBankName', 'personal bank'], ['personalAccountNumber', 'personal bank account number'],
  ['schoolAccountName', 'school account name'], ['schoolBankName', 'school bank'], ['schoolAccountNumber', 'school bank account number'],
] as const).map(([column, label]) => pathField({ key: `${rel}${column[0].toUpperCase()}${column.slice(1)}`, label: `${who} ${label}`, path: [rel, 'bankDetails', column], type: 'text', nullable: true, via: 2, protected: true }));

const SUBJECT_LIST = (r: { olympiadInterests?: string[]; olympiadInterestOther?: string | null } | null | undefined) =>
  (r ? joined([...(r.olympiadInterests ?? []), r.olympiadInterestOther]) : null);
const subjectsField = (key: string, label: string, at: readonly string[]): FieldDef => pathField({
  key, label, path: [...at, 'olympiadInterests'], type: 'text', filterable: false, sortable: false,
  display: (r) => SUBJECT_LIST(at.length ? read(r, at) as never : r),
});

export const ADMIN_SOURCES: Readonly<Record<string, SourceDef>> = {
  // ─── Schools ───────────────────────────────────────────────────────────────
  SCHOOLS: admin({
    key: 'SCHOOLS', label: 'Schools', group: 'Schools', model: 'school', rows: {},
    select: {
      id: true, name: true, code: true, location: true, countryCode: true, country: { select: { name: true } }, province: true, district: true, sector: true, cell: true, village: true,
      ownership: true, accommodation: true, isActive: true, source: true, createdAt: true, lastVerifiedAt: true, lastSourceSyncAt: true,
      teachers: { where: { isActive: true }, orderBy: { role: 'asc' }, select: { role: true, teacher: { select: { firstName: true, lastName: true, email: true, phone: true } } } },
      levels: { orderBy: { level: { sortOrder: 'asc' } }, select: { level: { select: { name: true } } } },
      programmes: { select: { programme: { select: { name: true } } } },
      students: { where: { role: 'STUDENT' }, select: { _count: { select: { testSubmissions: { where: { versionCount: { gt: 0 } } } } } } },
      _count: {
        select: {
          students: { where: { role: 'STUDENT' } }, teachers: { where: { isActive: true } },
          affiliations: { where: { supersededAt: null, status: 'VERIFIED' } },
        },
      },
    },
    defaultOrder: [{ name: 'asc' }],
    fields: [
      text('name', 'School name', ['name']), text('code', 'School code', ['code'], true), text('location', 'Location (as entered)', ['location']),
      text('country', 'Country', ['countryCode']), text('countryName', 'Country name', ['country', 'name']),
      text('province', 'Province', ['province'], true), text('district', 'District', ['district'], true), text('sector', 'Sector', ['sector'], true),
      text('cell', 'Cell', ['cell'], true), text('village', 'Village', ['village'], true), text('ownership', 'Ownership', ['ownership'], true),
      choice('accommodation', 'Day / boarding', ['accommodation'], vals(SchoolAccommodation), true),
      yesNo('active', 'Active', ['isActive']), choice('source', 'Source', ['source'], vals(SchoolSource)),
      date('createdAt', 'Added on', ['createdAt']), date('lastVerifiedAt', 'Last verified', ['lastVerifiedAt'], true),
      date('lastSourceSyncAt', 'Last compared with the directory', ['lastSourceSyncAt'], true),
      pathField({ key: 'students', label: 'Number of students', path: ['_count', 'students'], type: 'number', filterable: false, sortable: false }),
      pathField({ key: 'teachers', label: 'Number of teachers', path: ['_count', 'teachers'], type: 'number', filterable: false, sortable: false }),
      counted('verifiedStudents', 'Number of verified students', (r) => r._count.affiliations),
      counted('submissions', 'Number of test submissions', (r) => r.students.reduce((n: number, s: { _count: { testSubmissions: number } }) => n + s._count.testSubmissions, 0)),
      related({ key: 'primaryTeacher', label: 'Main teacher', rel: 'teachers', active: { isActive: true, role: 'PRIMARY' },
        display: (r) => joined(r.teachers.filter((t: { role: string }) => t.role === 'PRIMARY').map((t: { teacher: { firstName: string; lastName: string } }) => fullName(t.teacher))),
        match: (op, v) => { const m = nameCond(op, v); return m ? { teacher: m } : null; } }),
      related({ key: 'primaryTeacherEmail', label: 'Main teacher e-mail', rel: 'teachers', active: { isActive: true, role: 'PRIMARY' },
        display: (r) => joined(r.teachers.filter((t: { role: string }) => t.role === 'PRIMARY').map((t: { teacher: { email: string } }) => t.teacher.email)),
        match: (op, v) => { const c = textCond(op, v); return c ? { teacher: { email: c } } : null; } }),
      related({ key: 'primaryTeacherPhone', label: 'Main teacher phone', rel: 'teachers', active: { isActive: true, role: 'PRIMARY' }, protected: true,
        display: (r) => joined(r.teachers.filter((t: { role: string }) => t.role === 'PRIMARY').map((t: { teacher: { phone: string | null } }) => t.teacher.phone)),
        match: (op, v) => { const c = textCond(op, v); return c ? { teacher: { phone: c } } : null; } }),
      related({ key: 'teacherNames', label: 'Teachers', rel: 'teachers', active: { isActive: true },
        display: (r) => joined(r.teachers.map((t: { teacher: { firstName: string; lastName: string } }) => fullName(t.teacher))),
        match: (op, v) => { const m = nameCond(op, v); return m ? { teacher: m } : null; } }),
      related({ key: 'educationLevels', label: 'Education levels', rel: 'levels',
        display: (r) => joined(r.levels.map((l: { level: { name: string } }) => l.level.name)),
        match: (op, v) => { const c = textCond(op, v); return c ? { level: { name: c } } : null; } }),
      related({ key: 'schoolProgrammes', label: 'Combinations and trades', rel: 'programmes',
        display: (r) => joined(r.programmes.map((p: { programme: { name: string } }) => p.programme.name)),
        match: (op, v) => { const c = textCond(op, v); return c ? { programme: { name: c } } : null; } }),
    ],
  }),
  SCHOOL_TEACHERS: admin({
    key: 'SCHOOL_TEACHERS', label: 'School teachers', group: 'Schools', model: 'teacherSchoolAssignment', rows: {},
    select: {
      id: true, isActive: true, role: true, createdAt: true, endedAt: true,
      school: { select: { name: true, code: true, province: true, district: true, sector: true, cell: true, village: true } },
      teacher: {
        select: {
          firstName: true, lastName: true, email: true, username: true, gender: true, accountStatus: true, phone: true, olympiadInterests: true, olympiadInterestOther: true,
          bankDetails: { select: { personalAccountName: true, personalBankName: true, personalAccountNumber: true, schoolAccountName: true, schoolBankName: true, schoolAccountNumber: true } },
        },
      },
    },
    defaultOrder: [{ school: { name: 'asc' } }],
    fields: [
      text('schoolName', 'School name', ['school', 'name']), text('schoolCode', 'School code', ['school', 'code'], true),
      text('schoolProvince', 'School province', ['school', 'province'], true), text('schoolDistrict', 'School district', ['school', 'district'], true),
      text('schoolSector', 'School sector', ['school', 'sector'], true), text('schoolCell', 'School cell', ['school', 'cell'], true),
      text('schoolVillage', 'School village', ['school', 'village'], true),
      ...personFields('teacher', 'Teacher'), text('teacherUsername', 'Teacher username', ['teacher', 'username']),
      choice('teacherGender', 'Teacher gender', ['teacher', 'gender'], vals(Gender), true),
      choice('teacherAccountStatus', 'Teacher account status', ['teacher', 'accountStatus'], vals(AccountStatus)),
      subjectsField('teacherSubjects', 'Teacher Olympiad subjects', ['teacher']),
      // Owner 2026-11-30: the school's primary teacher (TeacherSchoolRole PRIMARY) — yes / no.
      { key: 'primaryTeacher', label: 'Main teacher', type: 'boolean', value: (r) => r.role === 'PRIMARY',
        where: (op: FilterOp, v: unknown) => (op === 'eq' && (v === true || v === false || v === 'true' || v === 'false') ? { role: v === true || v === 'true' ? 'PRIMARY' : 'SECONDARY' } : null),
        orderBy: (dir: 'asc' | 'desc') => [{ role: dir }] },
      yesNo('active', 'Active', ['isActive']), date('createdAt', 'Since', ['createdAt']), date('endedAt', 'Until', ['endedAt'], true),
      pathField({ key: 'teacherPhone', label: 'Teacher phone', path: ['teacher', 'phone'], type: 'text', nullable: true, protected: true }),
      ...bankOf('teacher', 'Teacher'),
    ],
  }),

  // ─── Competitions ──────────────────────────────────────────────────────────
  // Owner 2026-12-09: Administrators build reports of the registered schools and share them with anyone, choosing every
  // field themselves. No field here is protected: Administrators already see these registrations in full (contacts and
  // bank accounts) in Competitions › Registrations and its export (competitions.registrations.manage).
  COMPETITION_REGISTRATIONS: admin({
    key: 'COMPETITION_REGISTRATIONS', label: 'Competition registrations', group: 'Schools', model: 'competitionRegistration', rows: {},
    select: {
      id: true, reference: true, status: true, submittedAt: true, updatedAt: true, schoolId: true, schoolName: true, schoolCode: true,
      schoolProvince: true, schoolDistrict: true, schoolSector: true, schoolCell: true, schoolType: true,
      contactFirstName: true, contactLastName: true, contactEmail: true, contactPhone: true, contactRole: true, contactRoleOther: true,
      headTeacherFirstName: true, headTeacherLastName: true, headTeacherEmail: true, headTeacherPhone: true,
      coordinatorFirstName: true, coordinatorLastName: true, coordinatorEmail: true, coordinatorPhone: true, coordinatorTestDeliveryEmail: true,
      schoolBankName: true, schoolAccountNumber: true, coordinatorBankName: true, coordinatorAccountNumber: true,
      primaryP5P6: true, juniorS1S3: true, seniorS4S5: true, totalStudents: true, comments: true, additionalInfo: true,
      edition: { select: { name: true, year: true } },
    },
    defaultOrder: [{ submittedAt: 'asc' }],
    fields: [
      text('reference', 'Reference', ['reference']),
      text('edition', 'Edition', ['edition', 'name']), num('editionYear', 'Edition year', ['edition', 'year']),
      choice('status', 'Status', ['status'], vals(CompetitionRegistrationStatus)),
      date('submittedAt', 'Submitted', ['submittedAt']), date('updatedAt', 'Last changed', ['updatedAt']),
      text('schoolName', 'School', ['schoolName']), text('schoolCode', 'School code', ['schoolCode'], true),
      { key: 'notListed', label: 'School not listed', type: 'boolean', value: (r) => r.schoolId === null,
        where: (op: FilterOp, v: unknown) => (op === 'eq' && (v === true || v === false || v === 'true' || v === 'false') ? { schoolId: v === true || v === 'true' ? null : { not: null } } : null) },
      text('schoolProvince', 'Province', ['schoolProvince']), text('schoolDistrict', 'District', ['schoolDistrict']),
      text('schoolSector', 'Sector', ['schoolSector']), text('schoolCell', 'Cell', ['schoolCell'], true),
      choice('schoolType', 'School type', ['schoolType'], vals(CompetitionSchoolType)),
      pathField({ key: 'contactName', label: 'Contact person', path: ['contactLastName'], type: 'text', display: (r) => fullName({ firstName: r.contactFirstName, lastName: r.contactLastName }) }),
      choice('contactRole', 'Contact role', ['contactRole'], vals(CompetitionContactRole)),
      text('contactRoleOther', 'Contact role (other)', ['contactRoleOther'], true),
      text('contactEmail', 'Contact e-mail', ['contactEmail']), text('contactPhone', 'Contact phone', ['contactPhone']),
      pathField({ key: 'headTeacherName', label: 'Head teacher', path: ['headTeacherLastName'], type: 'text', display: (r) => fullName({ firstName: r.headTeacherFirstName, lastName: r.headTeacherLastName }) }),
      text('headTeacherEmail', 'Head teacher e-mail', ['headTeacherEmail']), text('headTeacherPhone', 'Head teacher phone', ['headTeacherPhone']),
      pathField({ key: 'coordinatorName', label: 'Coordinating teacher', path: ['coordinatorLastName'], type: 'text', display: (r) => fullName({ firstName: r.coordinatorFirstName, lastName: r.coordinatorLastName }) }),
      text('coordinatorEmail', 'Coordinating teacher e-mail', ['coordinatorEmail']), text('coordinatorPhone', 'Coordinating teacher phone', ['coordinatorPhone']),
      text('testDeliveryEmail', 'E-mail for receiving the tests', ['coordinatorTestDeliveryEmail']),
      text('schoolBankName', 'School bank', ['schoolBankName'], true), text('schoolAccountNumber', 'School account number', ['schoolAccountNumber'], true),
      text('coordinatorBankName', "Coordinating teacher's bank", ['coordinatorBankName'], true),
      text('coordinatorAccountNumber', "Coordinating teacher's account number", ['coordinatorAccountNumber'], true),
      num('studentsP4P6', 'Estimated students P4–P6', ['primaryP5P6']), num('studentsS1S3', 'Estimated students S1–S3', ['juniorS1S3']),
      num('studentsS4S5', 'Estimated students S4–S5', ['seniorS4S5']), num('studentsTotal', 'Estimated students (total)', ['totalStudents']),
      text('comments', 'Comments', ['comments'], true), text('additionalInfo', 'Additional information', ['additionalInfo'], true),
    ],
  }),

  // ─── Learning ──────────────────────────────────────────────────────────────
  TEST_RESULTS: admin({
    key: 'TEST_RESULTS', label: 'Test results', group: 'Learning', model: 'testSubmission', rows: {},
    select: {
      id: true, status: true, level: true, firstSubmittedAt: true, lastSubmittedAt: true, publishedAt: true, versionCount: true,
      test: { select: { title: true, division: true, maxMarks: true, opensAt: true, closesAt: true, discipline: { select: { name: true } } } },
      student: STUDENT_WITH_CAMPS, finalMarking: { select: { totalMarks: true, approvedAt: true } }, flags: FLAGS_SELECT,
      _count: { select: { corrections: true } },
    },
    defaultOrder: [{ lastSubmittedAt: { sort: 'desc', nulls: 'last' } }],
    fields: [
      ...personFields('student', 'Student'), text('studentSchool', 'School', ['student', 'school', 'name'], false, 2),
      text('studentDistrict', 'School district', ['student', 'school', 'district'], true, 2), ...studentDetails(),
      text('test', 'Test', ['test', 'title']), text('subject', 'Subject', ['test', 'discipline', 'name']), text('division', 'Division', ['test', 'division']),
      ...campFields(),
      date('testOpensAt', 'Test opens', ['test', 'opensAt']), date('testClosesAt', 'Test closes', ['test', 'closesAt']),
      text('level', 'Level', ['level'], true), choice('status', 'Status', ['status'], vals(TestSubmissionStatus)),
      pathField({ key: 'marks', label: 'Marks', path: ['finalMarking', 'totalMarks'], type: 'number', nullable: true, via: 1, display: (r) => toMarks(r.finalMarking?.totalMarks) }),   // numeric(7,2): a number, not a Decimal
      num('maxMarks', 'Out of', ['test', 'maxMarks']),
      pathField({ key: 'percentage', label: 'Percentage', path: ['finalMarking', 'totalMarks'], type: 'number', filterable: false, sortable: false,
        display: (r) => { const m = toMarks(r.finalMarking?.totalMarks); return m === null || !r.test?.maxMarks ? null : Math.round((m / r.test.maxMarks) * 1000) / 10; } }),
      date('marksApprovedAt', 'Marks approved on', ['finalMarking', 'approvedAt'], true),
      num('versions', 'Times submitted', ['versionCount']), date('firstSubmittedAt', 'First submitted', ['firstSubmittedAt'], true),
      date('lastSubmittedAt', 'Last submitted', ['lastSubmittedAt'], true), date('publishedAt', 'Results published', ['publishedAt'], true),
      { key: 'corrections', label: 'Corrections', type: 'number', value: (r) => r._count?.corrections ?? 0, orderBy: (dir: 'asc' | 'desc') => [{ corrections: { _count: dir } }] },
      ...flagFields(),
    ],
  }),
  ASSIGNMENT_GRADES: admin({
    key: 'ASSIGNMENT_GRADES', label: 'Assignment grades', group: 'Learning', model: 'submission', rows: {},
    select: {
      id: true, status: true, isLate: true, submittedAt: true, pointsAwarded: true, publishedAt: true, revisionCount: true, resubmissionRequestedAt: true,
      assignment: { select: { title: true, maximumMarks: true, points: true, deadline: true, course: { select: { title: true, discipline: { select: { name: true } } } }, division: { select: { name: true } } } },
      publishedReview: { select: { score: true, percentage: true } },
      student: STUDENT,
    },
    defaultOrder: [{ submittedAt: { sort: 'desc', nulls: 'last' } }],
    fields: [
      ...personFields('student', 'Student'), text('studentSchool', 'School', ['student', 'school', 'name'], false, 2),
      text('studentDistrict', 'School district', ['student', 'school', 'district'], true, 2), ...studentDetails(),
      text('assignment', 'Assignment', ['assignment', 'title']), text('course', 'Course', ['assignment', 'course', 'title']),
      text('subject', 'Subject', ['assignment', 'course', 'discipline', 'name']),
      text('division', 'Division', ['assignment', 'division', 'name']), choice('status', 'Status', ['status'], vals(SubmissionStatus)),
      num('score', 'Score', ['publishedReview', 'score'], true, 1), num('scorePercentage', 'Score (%)', ['publishedReview', 'percentage'], true, 1),
      num('points', 'Points awarded', ['pointsAwarded']), num('pointsAvailable', 'Points available', ['assignment', 'points']),
      num('maximumMarks', 'Out of', ['assignment', 'maximumMarks']),
      yesNo('late', 'Late', ['isLate']), num('revisions', 'Revisions', ['revisionCount']),
      date('submittedAt', 'Submitted', ['submittedAt'], true), date('deadline', 'Deadline', ['assignment', 'deadline']), date('publishedAt', 'Grade published', ['publishedAt'], true),
      date('resubmissionRequestedAt', 'Resubmission requested', ['resubmissionRequestedAt'], true),
    ],
  }),
  ENROLMENTS: admin({
    key: 'ENROLMENTS', label: 'Course enrolments', group: 'Learning', model: 'courseEnrollment', rows: {},
    select: {
      id: true, status: true, firstOpenedAt: true, lastOpenedAt: true, completedAt: true,
      course: { select: { title: true, code: true, status: true, discipline: { select: { name: true } } } }, student: STUDENT,
    },
    defaultOrder: [{ lastOpenedAt: 'desc' }],
    fields: [
      ...personFields('student', 'Student'), text('studentSchool', 'School', ['student', 'school', 'name'], false, 2),
      text('studentDistrict', 'School district', ['student', 'school', 'district'], true, 2), ...studentDetails(),
      text('course', 'Course', ['course', 'title']), text('courseCode', 'Course code', ['course', 'code']),
      text('subject', 'Subject', ['course', 'discipline', 'name']), choice('courseStatus', 'Course status', ['course', 'status'], vals(CourseStatus)),
      choice('status', 'Status', ['status'], vals(CourseEnrollmentStatus)), date('firstOpenedAt', 'First opened', ['firstOpenedAt']),
      date('lastOpenedAt', 'Last opened', ['lastOpenedAt']), date('completedAt', 'Completed', ['completedAt'], true),
    ],
  }),

  // ─── Applications ──────────────────────────────────────────────────────────
  TEACHER_APPLICATIONS: admin({
    key: 'TEACHER_APPLICATIONS', label: 'Teacher applications', group: 'Applications', model: 'teacherApplication', rows: {},
    select: {
      id: true, firstName: true, lastName: true, username: true, email: true, phone: true, country: true, gender: true, status: true,
      olympiadInterests: true, olympiadInterestOther: true,
      schoolProvince: true, schoolDistrict: true, schoolSector: true, proposedSchoolName: true, proposedSchoolCode: true, proposedSchoolCell: true,
      proposedSchoolVillage: true, proposedSchoolOwnership: true, proposedSchoolAccommodation: true, position: true, yearsOfExperience: true,
      homeProvince: true, homeDistrict: true, homeSector: true, rejectionReason: true, decisionNote: true, schoolVerifiedAt: true,
      createdAt: true, updatedAt: true, decidedAt: true, school: { select: { name: true, code: true } }, assignedSchool: { select: { name: true, code: true } },
      user: { select: { username: true } },
    },
    defaultOrder: [{ createdAt: 'desc' }],
    fields: [
      pathField({ key: 'name', label: 'Applicant name', path: ['lastName'], type: 'text', display: (r) => `${r.firstName} ${r.lastName}`.trim() }),
      text('email', 'E-mail', ['email']), text('username', 'Username', ['username']), text('country', 'Country', ['country']),
      choice('gender', 'Gender', ['gender'], vals(Gender), true), subjectsField('subjects', 'Olympiad subjects', []),
      choice('status', 'Status', ['status'], vals(TeacherApplicationStatus)),
      pathField({ key: 'school', label: 'School', path: ['school', 'name'], type: 'text', via: 1, display: (r) => r.school?.name ?? r.proposedSchoolName ?? null }),
      pathField({ key: 'schoolCode', label: 'School code', path: ['school', 'code'], type: 'text', nullable: true, via: 1, display: (r) => r.school?.code ?? r.proposedSchoolCode ?? null }),
      text('schoolProvince', 'School province', ['schoolProvince']), text('schoolDistrict', 'School district', ['schoolDistrict']),
      text('schoolSector', 'School sector', ['schoolSector'], true),
      text('proposedSchoolName', 'School not listed: name', ['proposedSchoolName'], true), text('proposedSchoolCode', 'School not listed: code', ['proposedSchoolCode'], true),
      text('proposedSchoolCell', 'School not listed: cell', ['proposedSchoolCell'], true), text('proposedSchoolVillage', 'School not listed: village', ['proposedSchoolVillage'], true),
      text('proposedSchoolOwnership', 'School not listed: ownership', ['proposedSchoolOwnership'], true),
      choice('proposedSchoolAccommodation', 'School not listed: day / boarding', ['proposedSchoolAccommodation'], vals(SchoolAccommodation), true),
      date('schoolVerifiedAt', 'School linked on', ['schoolVerifiedAt'], true),
      text('assignedSchool', 'Assigned school', ['assignedSchool', 'name'], false, 1),
      text('position', 'Position', ['position'], true), num('experience', 'Years of experience', ['yearsOfExperience'], true),
      date('createdAt', 'Applied on', ['createdAt']), date('updatedAt', 'Last changed', ['updatedAt']), date('decidedAt', 'Decided on', ['decidedAt'], true),
      text('rejectionReason', 'Rejection reason', ['rejectionReason'], true), text('decisionNote', 'Decision note', ['decisionNote'], true),
      text('accountUsername', 'Account username', ['user', 'username'], false, 1),
      { ...text('phone', 'Phone number', ['phone']), protected: true },
      { ...text('homeProvince', 'Home province', ['homeProvince'], true), protected: true },
      { ...text('homeDistrict', 'Home district', ['homeDistrict'], true), protected: true },
      { ...text('homeSector', 'Home sector', ['homeSector'], true), protected: true },
    ],
  }),
  COACH_APPLICATIONS: admin({
    key: 'COACH_APPLICATIONS', label: 'Coach applications', group: 'Applications', model: 'mentorRequest', rows: {},
    select: {
      id: true, firstName: true, lastName: true, username: true, email: true, phone: true, country: true, gender: true, occupation: true, educationLevel: true,
      olympiadInterests: true, olympiadInterestOther: true, affiliation: true, expertise: true, relevantExperience: true, yearsOfExperience: true, status: true,
      rejectionReason: true, homeProvince: true, homeDistrict: true, homeSector: true, createdAt: true, updatedAt: true, user: { select: { username: true } },
    },
    defaultOrder: [{ createdAt: 'desc' }],
    fields: [
      pathField({ key: 'name', label: 'Applicant name', path: ['lastName'], type: 'text', display: (r) => `${r.firstName} ${r.lastName}`.trim() }),
      text('email', 'E-mail', ['email']), text('username', 'Username', ['username']), text('country', 'Country', ['country'], true),
      choice('gender', 'Gender', ['gender'], vals(Gender), true), subjectsField('subjects', 'Olympiad subjects', []),
      choice('status', 'Status', ['status'], vals(MentorRequestStatus)), text('occupation', 'Occupation', ['occupation'], true),
      choice('educationLevel', 'Education level', ['educationLevel'], vals(CoachEducationLevel), true),
      text('affiliation', 'Affiliation', ['affiliation'], true), text('expertise', 'Areas of expertise', ['expertise'], true),
      text('relevantExperience', 'Relevant experience', ['relevantExperience'], true), num('experience', 'Years of experience', ['yearsOfExperience'], true),
      date('createdAt', 'Applied on', ['createdAt']), date('updatedAt', 'Last changed', ['updatedAt']),
      text('rejectionReason', 'Rejection reason', ['rejectionReason'], true), text('accountUsername', 'Account username', ['user', 'username'], false, 1),
      { ...text('phone', 'Phone number', ['phone'], true), protected: true },
      { ...text('homeProvince', 'Home province', ['homeProvince'], true), protected: true },
      { ...text('homeDistrict', 'Home district', ['homeDistrict'], true), protected: true },
      { ...text('homeSector', 'Home sector', ['homeSector'], true), protected: true },
    ],
  }),

  // ─── Administration ────────────────────────────────────────────────────────
  BANKING: admin({
    key: 'BANKING', label: 'Banking information', group: 'Administration', model: 'userBankDetails', superAdminOnly: true, rows: {}, idField: 'userId',
    select: {
      userId: true, personalAccountName: true, personalBankName: true, personalAccountNumber: true,
      schoolAccountName: true, schoolBankName: true, schoolAccountNumber: true, createdAt: true, updatedAt: true,
      user: {
        select: {
          ...PERSON.select, username: true, phone: true,
          teacherSchools: { where: { isActive: true }, orderBy: { role: 'asc' }, select: { role: true, school: { select: { name: true, code: true } } } },
          programmeMemberships: { where: { isActive: true }, select: { discipline: { select: { name: true } } } },
        },
      },
    },
    defaultOrder: [{ updatedAt: 'desc' }],
    fields: [
      ...personFields('user', 'Person'), text('userUsername', 'Username', ['user', 'username']),
      choice('role', 'Role', ['user', 'role'], ['TEACHER', 'MENTOR', 'HEAD_COACH']),
      pathField({ key: 'status', label: 'Status', path: ['updatedAt'], type: 'text', filterable: false, sortable: false,
        display: (r) => bankingSummary(r.user.role, r).status }),
      text('personalAccountName', 'Personal account name', ['personalAccountName'], true), text('personalBankName', 'Personal bank', ['personalBankName'], true),
      pathField({ key: 'personalAccountNumber', label: 'Personal account number', path: ['personalAccountNumber'], type: 'text', filterable: false, sortable: false, protected: true }),
      text('schoolAccountName', 'School account name', ['schoolAccountName'], true), text('schoolBankName', 'School bank', ['schoolBankName'], true),
      pathField({ key: 'schoolAccountNumber', label: 'School account number', path: ['schoolAccountNumber'], type: 'text', filterable: false, sortable: false, protected: true }),
      related({ key: 'userSchools', label: 'Schools (teacher)', at: ['user'], rel: 'teacherSchools', active: { isActive: true },
        display: (r) => joined(r.user.teacherSchools.map((t: { role: string; school: { name: string } }) => `${t.school.name}${t.role === 'PRIMARY' ? ' (main teacher)' : ''}`)),
        match: (op, v) => { const c = textCond(op, v); return c ? { school: { name: c } } : null; } }),
      related({ key: 'userSchoolCodes', label: 'School codes (teacher)', at: ['user'], rel: 'teacherSchools', active: { isActive: true },
        display: (r) => joined(r.user.teacherSchools.map((t: { school: { code: string | null } }) => t.school.code)),
        match: (op, v) => { const c = textCond(op, v); return c ? { school: { code: c } } : null; } }),
      related({ key: 'userProgrammes', label: 'Programmes', at: ['user'], rel: 'programmeMemberships', active: { isActive: true },
        display: (r) => joined(r.user.programmeMemberships.map((m: { discipline: { name: string } }) => m.discipline.name)),
        match: (op, v) => { const c = textCond(op, v); return c ? { discipline: { name: c } } : null; } }),
      pathField({ key: 'userPhone', label: 'Phone number', path: ['user', 'phone'], type: 'text', nullable: true, protected: true }),
      date('createdAt', 'First given', ['createdAt']), date('updatedAt', 'Last changed', ['updatedAt']),
    ],
  }),
  PROGRAMME_MEMBERS: admin({
    key: 'PROGRAMME_MEMBERS', label: 'Programmes and members', group: 'Administration', model: 'programmeMembership', rows: {},
    select: {
      id: true, isActive: true, source: true, createdAt: true, endedAt: true, discipline: { select: { name: true, code: true } },
      user: { select: { ...PERSON.select, username: true, gender: true, accountStatus: true, gradeLevel: true, division: { select: { name: true } } } },
    },
    defaultOrder: [{ discipline: { name: 'asc' } }],
    fields: [
      text('programme', 'Programme', ['discipline', 'name']), text('programmeCode', 'Programme code', ['discipline', 'code']), ...personFields('user', 'Member'),
      text('userUsername', 'Member username', ['user', 'username']),
      choice('role', 'Role', ['user', 'role'], vals(Role)), yesNo('active', 'Active', ['isActive']),
      choice('userGender', 'Member gender', ['user', 'gender'], vals(Gender), true),
      choice('userAccountStatus', 'Member account status', ['user', 'accountStatus'], vals(AccountStatus)),
      text('userSchool', 'Member school', ['user', 'school', 'name'], false, 2), text('userDistrict', 'Member school district', ['user', 'school', 'district'], true, 2),
      choice('userClass', 'Member class', ['user', 'gradeLevel'], vals(GradeLevel), true),
      text('userLevel', 'Member Olympiad level', ['user', 'division', 'name'], false, 2),
      choice('source', 'Added by', ['source'], vals(MembershipSource)), date('createdAt', 'Joined', ['createdAt']), date('endedAt', 'Left', ['endedAt'], true),
    ],
  }),
  SUBSCRIBERS: admin({
    key: 'SUBSCRIBERS', label: 'News subscribers', group: 'Administration', model: 'subscriber', rows: {},
    select: {
      id: true, email: true, fullName: true, kind: true, interests: true, country: true, source: true, status: true, subscribedAt: true, unsubscribedAt: true,
      unsubscribeReason: true, userId: true,
    },
    defaultOrder: [{ subscribedAt: 'desc' }],
    fields: [
      text('email', 'E-mail', ['email']), text('name', 'Name', ['fullName'], true), choice('kind', 'Kind', ['kind'], vals(SubscriberKind), true),
      pathField({ key: 'interests', label: 'Interests', path: ['interests'], type: 'text', filterable: false, sortable: false,
        display: (r) => (r.interests?.length ? r.interests.join(', ') : 'Every subject') }),
      text('country', 'Country', ['country'], true), choice('source', 'Source', ['source'], vals(SubscriberSource)),
      choice('status', 'Status', ['status'], vals(SubscriberStatus)), date('subscribedAt', 'Subscribed', ['subscribedAt']),
      date('unsubscribedAt', 'Unsubscribed', ['unsubscribedAt'], true), text('unsubscribeReason', 'Reason for unsubscribing', ['unsubscribeReason'], true),
      { key: 'hasAccount', label: 'Has an account', type: 'boolean', value: (r) => r.userId !== null,
        where: (op: FilterOp, v: unknown) => (op === 'eq' && (v === true || v === false || v === 'true' || v === 'false') ? (v === true || v === 'true' ? { userId: { not: null } } : { userId: null }) : null) },
    ],
  }),
  ACTIVITY: admin({
    key: 'ACTIVITY', label: 'Activity log', group: 'Administration', model: 'activityLog', rows: {},
    select: { id: true, type: true, createdAt: true, course: { select: { title: true, discipline: { select: { name: true } } } }, user: { select: { ...PERSON.select, username: true } } },
    defaultOrder: [{ createdAt: 'desc' }],
    fields: [
      ...personFields('user', 'Person'), text('userUsername', 'Username', ['user', 'username']), choice('role', 'Role', ['user', 'role'], vals(Role)),
      text('userSchool', 'School', ['user', 'school', 'name'], false, 2),
      choice('type', 'Activity', ['type'], vals(ActivityType)), text('course', 'Course', ['course', 'title'], false, 1),
      text('subject', 'Subject', ['course', 'discipline', 'name'], false, 1), date('createdAt', 'When', ['createdAt']),
    ],
  }),
};

/** The field builders, for the other source files (submissions). */
export { pathField, text as textField, date as dateField, num as numField, choice as choiceField, personFields, vals, studentDetails };
