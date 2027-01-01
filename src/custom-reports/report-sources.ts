/**
 * Custom report sources (owner 2026-11-22): what a report may list, field by field. Every row is a user account; each
 * source fixes which accounts (students, coaches, teachers, every user) and which fields may be chosen, filtered and
 * sorted. Personal data (phone numbers, a guardian's phone, date of birth, home place, bank account numbers) are
 * PROTECTED fields (owner 2026-11-25; 2027-01-01: every Administrator may add date of birth, phone numbers and home
 * place — bank details and parental forms stay the Super Admin's, `superAdminField`): only they may add them to a report, every run or download that shows
 * them is recorded in the audit log, and anyone else who runs a shared report sees them blank. Bank details (owner
 * 2026-11-30: "teachers with their names, bank names, bank account number … shareable"): account name, bank and the FULL
 * account number, so the Super Admin's Excel / PDF can be used and shared. Passwords and tokens are a field of no source.
 *
 * Sources (owner 2026-11-25): the people lists (scope "people": each viewer within their own scope) and, for
 * Administrators only (scope "admin"), schools, learning, applications and administration data — each with its own
 * table (`model`), rows and fields (report-sources-admin.ts).
 */
import type { Prisma } from '../generated/prisma/client.js';
import { ADMIN_SOURCES } from './report-sources-admin.js';
import { personNameWhere } from './report-names.js';
import { CAMP_SOURCES } from './report-sources-camp.js';
import { SUBMISSION_SOURCES } from './report-sources-submissions.js';

export type FieldType = 'text' | 'enum' | 'date' | 'boolean' | 'list' | 'number';
export type FilterOp = 'eq' | 'neq' | 'in' | 'contains' | 'gte' | 'lte' | 'isEmpty' | 'isNotEmpty';

const SUBMITTED = { versionCount: { gt: 0 } } as const;
const NAME = { select: { firstName: true, lastName: true } } as const;

export const ROW_SELECT = {
  id: true, firstName: true, lastName: true, username: true, email: true, role: true, accountStatus: true, createdAt: true, lastLoginAt: true,
  activatedAt: true, provider: true, avatarFileId: true, points: true, problemsSolved: true,
  country: true, gender: true, gradeLevel: true, olympiadInterests: true, olympiadInterestOther: true,
  school: {
    select: {
      name: true, code: true, province: true, district: true, sector: true, cell: true, village: true, ownership: true,
      // The teachers of a student's school (the primary teacher first).
      teachers: { where: { isActive: true }, orderBy: { role: 'asc' }, select: { role: true, teacher: NAME } },
    },
  },
  division: { select: { code: true, name: true } },
  teacherSchools: { where: { isActive: true }, orderBy: { role: 'asc' }, select: { role: true, school: { select: { name: true, code: true, province: true, district: true, sector: true } } } },
  mentorAssignments: { where: { isActive: true }, select: { course: { select: { title: true } }, division: { select: { name: true } } } },
  // Connected records (owner 2026-11-30: "all the data they have + the ones connected to them").
  schoolAffiliations: { where: { supersededAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } },
  teacherStudentsAsStudent: { where: { isActive: true }, select: { teacher: NAME } },
  programmeMemberships: { where: { isActive: true }, orderBy: { discipline: { sortOrder: 'asc' } }, select: { discipline: { select: { name: true } } } },
  testSubmissions: {
    where: SUBMITTED, orderBy: { lastSubmittedAt: { sort: 'desc', nulls: 'last' } }, take: 1,
    select: { status: true, lastSubmittedAt: true, test: { select: { title: true, discipline: { select: { name: true } } } } },
  },
  achievements: { where: { status: 'PUBLISHED' }, orderBy: { year: 'desc' }, select: { title: true, year: true } },
  markerAuthorizations: { where: { revokedAt: null }, select: { discipline: { select: { name: true } } } },
  marksReportAccess: { select: { discipline: { select: { name: true } } } },
  coachRestrictions: { where: { liftedAt: null }, select: { capability: true, discipline: { select: { name: true } } } },
  mentorRequest: { select: { occupation: true, educationLevel: true, affiliation: true, yearsOfExperience: true, expertise: true } },
  teacherApplication: { select: { position: true, yearsOfExperience: true } },
  _count: {
    select: {
      mentorAssignments: { where: { isActive: true } },
      testSubmissions: { where: SUBMITTED },
      submissions: { where: { submittedAt: { not: null } } },
      courseEnrollments: true,
      testMarkerAssignments: { where: { endedAt: null } },
      testMarkings: { where: { status: { in: ['SUBMITTED', 'APPROVED'] } } },
      qmMarkerOf: { where: { endedAt: null } },
      teacherStudentsAsTeacher: { where: { isActive: true } },
    },
  },
  // Protected fields (shown only to the Super Admin; see the file header).
  phone: true, guardianPhone: true, dateOfBirth: true, homeProvince: true, homeDistrict: true, homeSector: true,
  bankDetails: { select: { personalAccountName: true, personalBankName: true, personalAccountNumber: true, schoolAccountName: true, schoolBankName: true, schoolAccountNumber: true } },
} as const satisfies Prisma.UserSelect;

/** A row as read from the database (ROW_SELECT). */
export type Row = Prisma.UserGetPayload<{ select: typeof ROW_SELECT }>;

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  /** enum fields: the allowed values. */
  values?: readonly string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each source reads its own table's row
  value: (r: any) => string | number | boolean | Date | null;
  /** Filter: a where clause (of the source's table) for (op, value); absent: not filterable. */
  where?: (op: FilterOp, v: unknown) => object | null;
  /** Sort: absent: not sortable. */
  orderBy?: (dir: 'asc' | 'desc') => object[];
  /** Personal data: only Administrators may add it; blank for anyone else (see the file header). */
  protected?: boolean;
  /** A protected field for the Super Admin only (bank details, parental forms). */
  superAdminField?: boolean;
  /** Staff decisions (Suspected to Cheat / Coming to Camp): blank for anyone but Administrators, Head Coaches and Coaches. */
  staffOnly?: boolean;
}

const SUBJECTS = ['MATHEMATICS', 'PHYSICS', 'COMPUTING'] as const;
const STATUSES = ['ACTIVE', 'DEACTIVATED', 'SUSPENDED', 'ARCHIVED'] as const;
const GRADES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;
const ROLES = ['STUDENT', 'TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN'] as const;

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);
const asDate = (v: unknown): Date | null => {
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
const ins = { mode: 'insensitive' as const };

/**
 * Columns that may be empty (NULL) in the database. Only these may be tested for NULL or sorted with "empty last":
 * Prisma refuses both on a required column, which surfaced as a server error (owner report 2026-11-25).
 */
const NULLABLE = new Set(['country', 'gradeLevel', 'gender', 'lastLoginAt', 'activatedAt', 'phone', 'guardianPhone', 'dateOfBirth', 'homeProvince', 'homeDistrict', 'homeSector']);
/** A filter that matches no row / every row (for "is empty" / "is not empty" on a column that is never empty). */
const NONE: Prisma.UserWhereInput = { id: { in: [] } };
const ALL: Prisma.UserWhereInput = {};
/** Sort by a User column: empty values last where the column may be empty. */
const sortBy = (column: string, dir: 'asc' | 'desc') =>
  [{ [column]: NULLABLE.has(column) ? { sort: dir, nulls: 'last' } : dir } as Prisma.UserOrderByWithRelationInput];

/** Text column of the User row. */
function text(key: string, label: string, column: 'firstName' | 'lastName' | 'username' | 'email' | 'country' | 'phone' | 'guardianPhone' | 'homeProvince' | 'homeDistrict' | 'homeSector'): FieldDef {
  return {
    key, label, type: 'text', value: (r) => r[column] ?? null,
    where: (op, v) => {
      const s = String(v ?? '');
      switch (op) {
        case 'eq': return { [column]: { equals: s, ...ins } };
        case 'neq': return { NOT: { [column]: { equals: s, ...ins } } };
        case 'contains': return { [column]: { contains: s, ...ins } };
        case 'isEmpty': return NULLABLE.has(column) ? { OR: [{ [column]: null }, { [column]: '' }] } : { [column]: '' };
        case 'isNotEmpty': return NULLABLE.has(column) ? { AND: [{ [column]: { not: null } }, { NOT: { [column]: '' } }] } : { NOT: { [column]: '' } };
        default: return null;
      }
    },
    orderBy: (dir) => sortBy(column, dir),
  };
}

/** Enum column of the User row. */
function enumField(key: string, label: string, column: 'role' | 'accountStatus' | 'gradeLevel' | 'gender' | 'provider', values: readonly string[]): FieldDef {
  return {
    key, label, type: 'enum', values, value: (r) => (r as unknown as Record<string, string | null>)[column] ?? null,
    where: (op, v) => {
      const list = asList(v).filter((x) => values.includes(x));
      switch (op) {
        case 'eq': return list[0] ? { [column]: list[0] } : null;
        case 'neq': return list[0] ? { NOT: { [column]: list[0] } } : null;
        case 'in': return list.length ? { [column]: { in: list } } : null;
        case 'isEmpty': return NULLABLE.has(column) ? { [column]: null } : NONE;
        case 'isNotEmpty': return NULLABLE.has(column) ? { [column]: { not: null } } : ALL;
        default: return null;
      }
    },
    orderBy: (dir) => sortBy(column, dir),
  };
}

/** Date column of the User row. */
function dateField(key: string, label: string, column: 'createdAt' | 'lastLoginAt' | 'activatedAt' | 'dateOfBirth'): FieldDef {
  return {
    key, label, type: 'date', value: (r) => r[column],
    where: (op, v) => {
      const d = asDate(v);
      switch (op) {
        case 'gte': return d ? { [column]: { gte: d } } : null;
        case 'lte': return d ? { [column]: { lte: d } } : null;
        case 'isEmpty': return NULLABLE.has(column) ? { [column]: null } : NONE;
        case 'isNotEmpty': return NULLABLE.has(column) ? { [column]: { not: null } } : ALL;
        default: return null;
      }
    },
    orderBy: (dir) => sortBy(column, dir),
  };
}

const F = {
  fullName: { key: 'fullName', label: 'Full name', type: 'text', value: (r: Row) => `${r.firstName} ${r.lastName}`.trim(),
    // Every word of the name in the first or last name, any order (owner 2027-01-01); "is" works as "contains".
    where: (op: FilterOp, v: unknown) => (op === 'contains' || op === 'eq' ? personNameWhere(v) : null),
    orderBy: (dir: 'asc' | 'desc') => [{ lastName: dir }, { firstName: dir }] } satisfies FieldDef,
  firstName: text('firstName', 'First name', 'firstName'),
  lastName: text('lastName', 'Last name', 'lastName'),
  username: text('username', 'Username', 'username'),
  email: text('email', 'Email', 'email'),
  country: text('country', 'Country', 'country'),
  role: enumField('role', 'Role', 'role', ROLES),
  accountStatus: enumField('accountStatus', 'Account status', 'accountStatus', STATUSES),
  gender: enumField('gender', 'Gender', 'gender', ['FEMALE', 'MALE']),
  grade: enumField('grade', 'Grade', 'gradeLevel', GRADES),
  registeredAt: dateField('registeredAt', 'Registration date', 'createdAt'),
  lastLoginAt: dateField('lastLoginAt', 'Last login', 'lastLoginAt'),
  neverLoggedIn: { key: 'neverLoggedIn', label: 'Never logged in', type: 'boolean', value: (r: Row) => r.lastLoginAt === null,
    where: (op: FilterOp, v: unknown) => (op === 'eq' ? (v === true || v === 'true' ? { lastLoginAt: null } : { lastLoginAt: { not: null } }) : null) } satisfies FieldDef,
  school: { key: 'school', label: 'School', type: 'text', value: (r: Row) => r.school?.name ?? null,
    where: (op: FilterOp, v: unknown) => (op === 'contains' ? { school: { name: { contains: String(v ?? ''), ...ins } } }
      : op === 'eq' ? { school: { name: { equals: String(v ?? ''), ...ins } } } : op === 'isEmpty' ? { schoolId: null } : op === 'isNotEmpty' ? { schoolId: { not: null } } : null),
    orderBy: (dir: 'asc' | 'desc') => [{ school: { name: dir } }] } satisfies FieldDef,
  province: { key: 'province', label: 'School province', type: 'text', value: (r: Row) => r.school?.province ?? null,
    where: (op: FilterOp, v: unknown) => (op === 'eq' ? { school: { province: { equals: String(v ?? ''), ...ins } } } : op === 'contains' ? { school: { province: { contains: String(v ?? ''), ...ins } } } : null),
    orderBy: (dir: 'asc' | 'desc') => [{ school: { province: dir } }] } satisfies FieldDef,
  district: { key: 'district', label: 'School district', type: 'text', value: (r: Row) => r.school?.district ?? null,
    where: (op: FilterOp, v: unknown) => (op === 'eq' ? { school: { district: { equals: String(v ?? ''), ...ins } } } : op === 'contains' ? { school: { district: { contains: String(v ?? ''), ...ins } } } : null),
    orderBy: (dir: 'asc' | 'desc') => [{ school: { district: dir } }] } satisfies FieldDef,
  olympiadLevel: { key: 'olympiadLevel', label: 'Olympiad level', type: 'text', value: (r: Row) => r.division?.name ?? null,
    where: (op: FilterOp, v: unknown) => (op === 'eq' ? { division: { code: String(v ?? '') } } : op === 'in' ? { division: { code: { in: asList(v) } } } : null),
    orderBy: (dir: 'asc' | 'desc') => [{ division: { sortOrder: dir } }] } satisfies FieldDef,
  subjects: { key: 'subjects', label: 'Olympiad subjects', type: 'list', values: SUBJECTS,
    value: (r: Row) => [...r.olympiadInterests, ...(r.olympiadInterestOther ? [r.olympiadInterestOther] : [])].join(', ') || null,
    where: (op: FilterOp, v: unknown) => {
      const list = asList(v).filter((x) => (SUBJECTS as readonly string[]).includes(x)) as Array<(typeof SUBJECTS)[number]>;
      return op === 'in' && list.length ? { olympiadInterests: { hasSome: list } } : op === 'eq' && list[0] ? { olympiadInterests: { has: list[0] } }
        : op === 'isEmpty' ? { olympiadInterests: { isEmpty: true } } : null;
    } } satisfies FieldDef,
  teacherSchools: { key: 'teacherSchools', label: 'Schools (teacher)', type: 'text', value: (r: Row) => r.teacherSchools.map((t) => t.school.name).join(', ') || null,
    where: (op: FilterOp, v: unknown) => teacherSchoolWhere(op, { name: textMatch(op, v) }),
    orderBy: undefined } satisfies FieldDef,
  // Owner 2026-11-30: "the primary teachers from different schools" — a school's primary teacher (TeacherSchoolRole PRIMARY).
  primaryTeacher: { key: 'primaryTeacher', label: 'Main teacher of a school', type: 'boolean',
    value: (r: Row) => r.teacherSchools.some((t) => t.role === 'PRIMARY'),
    where: (op: FilterOp, v: unknown) => {
      if (op !== 'eq') return null;
      const some = { teacherSchools: { some: { isActive: true, role: 'PRIMARY' as const } } };
      return v === true || v === 'true' ? some : { NOT: some };
    } } satisfies FieldDef,
  primarySchool: { key: 'primarySchool', label: 'School where main teacher', type: 'text',
    value: (r: Row) => r.teacherSchools.filter((t) => t.role === 'PRIMARY').map((t) => t.school.name).join(', ') || null } satisfies FieldDef,
  teacherSchoolCodes: { key: 'teacherSchoolCodes', label: 'School codes (teacher)', type: 'text',
    value: (r: Row) => r.teacherSchools.map((t) => t.school.code).filter(Boolean).join(', ') || null,
    where: (op: FilterOp, v: unknown) => teacherSchoolWhere(op, { code: textMatch(op, v) }) } satisfies FieldDef,
  teacherProvince: { key: 'teacherProvince', label: 'School province (teacher)', type: 'text',
    value: (r: Row) => [...new Set(r.teacherSchools.map((t) => t.school.province).filter(Boolean))].join(', ') || null,
    where: (op: FilterOp, v: unknown) => teacherSchoolWhere(op, { province: textMatch(op, v) }) } satisfies FieldDef,
  teacherDistrict: { key: 'teacherDistrict', label: 'School district (teacher)', type: 'text',
    value: (r: Row) => [...new Set(r.teacherSchools.map((t) => t.school.district).filter(Boolean))].join(', ') || null,
    where: (op: FilterOp, v: unknown) => teacherSchoolWhere(op, { district: textMatch(op, v) }) } satisfies FieldDef,
  teacherSector: { key: 'teacherSector', label: 'School sector (teacher)', type: 'text',
    value: (r: Row) => [...new Set(r.teacherSchools.map((t) => t.school.sector).filter(Boolean))].join(', ') || null,
    where: (op: FilterOp, v: unknown) => teacherSchoolWhere(op, { sector: textMatch(op, v) }) } satisfies FieldDef,
  coachCourses: { key: 'coachCourses', label: 'Courses and divisions taught', type: 'text',
    value: (r: Row) => r.mentorAssignments.map((m) => `${m.course.title} (${m.division.name})`).join(', ') || null } satisfies FieldDef,
  coachAssignments: { key: 'coachAssignments', label: 'Number of course assignments', type: 'text', value: (r: Row) => r._count.mentorAssignments } satisfies FieldDef,
};

/** A text condition on a school column (teacher fields): "is" / "contains"; null when the operator does not apply. */
function textMatch(op: FilterOp, v: unknown): object | null {
  const s = String(v ?? '');
  return op === 'eq' ? { equals: s, ...ins } : op === 'contains' ? { contains: s, ...ins } : null;
}
/** Teachers with an ACTIVE school matching { column: condition } ("is" / "contains"), or with none for "is empty". */
function teacherSchoolWhere(op: FilterOp, school: Record<string, object | null>): object | null {
  const [column, cond] = Object.entries(school)[0];
  if (op === 'isEmpty') return { teacherSchools: { none: { isActive: true } } };
  if (op === 'isNotEmpty') return { teacherSchools: { some: { isActive: true, ...(column === 'name' ? {} : { school: { [column]: { not: null } } }) } } };
  return cond ? { teacherSchools: { some: { isActive: true, school: { [column]: cond } } } } : null;
}

/** A bank detail of the row (protected; the Super Admin only). */
const bank = (key: string, label: string, column: keyof NonNullable<Row['bankDetails']>): FieldDef => ({
  key, label, type: 'text', protected: true, superAdminField: true, value: (r: Row) => r.bankDetails?.[column] || null,
  where: (op, v) => {
    const s = String(v ?? '');
    switch (op) {
      case 'eq': return { bankDetails: { is: { [column]: { equals: s, ...ins } } } };
      case 'contains': return { bankDetails: { is: { [column]: { contains: s, ...ins } } } };
      case 'isEmpty': return { OR: [{ bankDetails: { is: null } }, { bankDetails: { is: { [column]: null } } }, { bankDetails: { is: { [column]: '' } } }] };
      case 'isNotEmpty': return { bankDetails: { is: { AND: [{ [column]: { not: null } }, { NOT: { [column]: '' } }] } } };
      default: return null;
    }
  },
});

// ─── Connected records (owner 2026-11-30: "all the data they have + the ones connected to them") ──────────────────────

const joined = (xs: ReadonlyArray<string | null | undefined>) => [...new Set(xs.filter((x): x is string => !!x))].join(', ') || null;
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();
const asNumber = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};
/** "is" / "contains" on a person's first or last name (a full name never matches a single column). */
const nameMatch = (op: FilterOp, v: unknown): object | null => (op === 'contains' || op === 'eq' ? personNameWhere(v) : null);

/** A column of the row's school (a student's or any account's own school): "is" / "contains" / empty; sorted, empty last. */
function schoolColumn(key: string, label: string, column: 'code' | 'sector' | 'cell' | 'village' | 'ownership'): FieldDef {
  return {
    key, label, type: 'text', value: (r: Row) => r.school?.[column] ?? null,
    where: (op, v) => {
      if (op === 'isEmpty') return { OR: [{ schoolId: null }, { school: { [column]: null } }, { school: { [column]: '' } }] };
      if (op === 'isNotEmpty') return { school: { AND: [{ [column]: { not: null } }, { NOT: { [column]: '' } }] } };
      const c = textMatch(op, v);
      return c ? { school: { [column]: c } } : null;
    },
    orderBy: (dir) => [{ school: { [column]: { sort: dir, nulls: 'last' } } }],
  };
}

/**
 * Records connected to the row through a to-many relation, shown as one joined list: "contains" (or "is") on one of them,
 * or none / some for "is empty" / "is not empty". `active`: which related records count (e.g. not ended).
 */
function related(key: string, label: string, value: (r: Row) => string | null, rel: string, active: object, match: (op: FilterOp, v: unknown) => object | null): FieldDef {
  return {
    key, label, type: 'text', value,
    where: (op, v) => {
      if (op === 'isEmpty') return { [rel]: { none: active } };
      if (op === 'isNotEmpty') return { [rel]: { some: active } };
      const m = match(op, v);
      return m ? { [rel]: { some: { ...active, ...m } } } : null;
    },
  };
}
const disciplineMatch = (op: FilterOp, v: unknown) => { const c = textMatch(op, v); return c ? { discipline: { name: c } } : null; };

/** A number counted from the row's connected records (display only: the count has its own conditions). */
const counted = (key: string, label: string, value: (r: Row) => number): FieldDef => ({ key, label, type: 'number', value });

/** A number column of the User row: is / from / to; sorted. */
function numberField(key: string, label: string, column: 'points' | 'problemsSolved'): FieldDef {
  return {
    key, label, type: 'number', value: (r: Row) => r[column],
    where: (op, v) => {
      const n = asNumber(v);
      if (n === null) return null;
      return op === 'eq' ? { [column]: n } : op === 'gte' ? { [column]: { gte: n } } : op === 'lte' ? { [column]: { lte: n } } : null;
    },
    orderBy: (dir) => [{ [column]: dir }],
  };
}

/**
 * A column of an optional one-to-one record of the row (a coach's or teacher's application): text "is" / "contains",
 * number "is" / from / to, enum "is" / any of; empty when the record or the column is missing; sorted, empty last.
 */
function oneField(key: string, label: string, rel: 'mentorRequest' | 'teacherApplication', column: string, type: 'text' | 'number' | 'enum', values?: readonly string[]): FieldDef {
  return {
    key, label, type, values,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the column of the related record
    value: (r: Row) => ((r[rel] as any)?.[column] as string | number | null | undefined) ?? null,
    where: (op, v) => {
      const is = (cond: object) => ({ [rel]: { is: { [column]: cond } } });
      if (op === 'isEmpty') return { OR: [{ [rel]: { is: null } }, is(null as never), ...(type === 'text' ? [is('' as never)] : [])] };
      if (op === 'isNotEmpty') return { [rel]: { is: { AND: [{ [column]: { not: null } }, ...(type === 'text' ? [{ NOT: { [column]: '' } }] : [])] } } };
      if (type === 'text') { const c = textMatch(op, v); return c ? is(c) : null; }
      if (type === 'enum') {
        const list = asList(v).filter((x) => values!.includes(x));
        return op === 'eq' && list[0] ? is({ equals: list[0] }) : op === 'in' && list.length ? is({ in: list }) : null;
      }
      const n = asNumber(v);
      if (n === null) return null;
      return op === 'eq' ? is({ equals: n }) : op === 'gte' ? is({ gte: n }) : op === 'lte' ? is({ lte: n }) : null;
    },
    orderBy: (dir) => [{ [rel]: { [column]: { sort: dir, nulls: 'last' } } }],
  };
}

const AFFILIATION = ['PENDING', 'VERIFIED', 'REJECTED', 'REVOKED'] as const;
const EDUCATION = ['SECONDARY', 'DIPLOMA', 'BACHELOR', 'MASTER', 'DOCTORATE', 'OTHER'] as const;
const CAPABILITY: Record<string, string> = { STUDENTS: 'students', COURSES: 'courses', MARKING: 'marking', RESULTS: 'results' };

const C = {
  activatedAt: dateField('activatedAt', 'Account activated on', 'activatedAt'),
  signInMethod: enumField('signInMethod', 'Sign-in method', 'provider', ['LOCAL', 'GOOGLE']),
  hasPicture: { key: 'hasPicture', label: 'Has a profile picture', type: 'boolean', value: (r: Row) => r.avatarFileId !== null,
    where: (op: FilterOp, v: unknown) => (op === 'eq' ? (v === true || v === 'true' ? { avatarFileId: { not: null } } : { avatarFileId: null }) : null) } satisfies FieldDef,
  points: numberField('points', 'Leaderboard points', 'points'),
  problemsSolved: numberField('problemsSolved', 'Problems solved', 'problemsSolved'),
  programmes: related('programmes', 'Programmes', (r) => joined(r.programmeMemberships.map((m) => m.discipline.name)), 'programmeMemberships', { isActive: true }, disciplineMatch),
  // A student's school.
  schoolCode: schoolColumn('schoolCode', 'School code', 'code'),
  schoolSector: schoolColumn('schoolSector', 'School sector', 'sector'),
  schoolCell: schoolColumn('schoolCell', 'School cell', 'cell'),
  schoolVillage: schoolColumn('schoolVillage', 'School village', 'village'),
  schoolOwnership: schoolColumn('schoolOwnership', 'School ownership', 'ownership'),
  schoolMembership: { key: 'schoolMembership', label: 'School membership status', type: 'enum', values: AFFILIATION,
    value: (r: Row) => r.schoolAffiliations[0]?.status ?? null,
    where: (op: FilterOp, v: unknown) => {
      const current = { supersededAt: null };
      if (op === 'isEmpty') return { schoolAffiliations: { none: current } };
      if (op === 'isNotEmpty') return { schoolAffiliations: { some: current } };
      const list = asList(v).filter((x) => (AFFILIATION as readonly string[]).includes(x)) as Array<(typeof AFFILIATION)[number]>;
      return op === 'eq' && list[0] ? { schoolAffiliations: { some: { ...current, status: list[0] } } }
        : op === 'in' && list.length ? { schoolAffiliations: { some: { ...current, status: { in: list } } } } : null;
    } } satisfies FieldDef,
  schoolPrimaryTeacher: { key: 'schoolPrimaryTeacher', label: 'School main teacher', type: 'text',
    value: (r: Row) => joined((r.school?.teachers ?? []).filter((t) => t.role === 'PRIMARY').map((t) => fullName(t.teacher))),
    where: (op: FilterOp, v: unknown) => {
      const primary = { isActive: true, role: 'PRIMARY' as const };
      if (op === 'isEmpty') return { OR: [{ schoolId: null }, { school: { teachers: { none: primary } } }] };
      if (op === 'isNotEmpty') return { school: { teachers: { some: primary } } };
      const m = nameMatch(op, v);
      return m ? { school: { teachers: { some: { ...primary, teacher: m } } } } : null;
    } } satisfies FieldDef,
  schoolTeachers: { key: 'schoolTeachers', label: 'Teachers of the school', type: 'text',
    value: (r: Row) => joined((r.school?.teachers ?? []).map((t) => fullName(t.teacher))),
    where: (op: FilterOp, v: unknown) => {
      if (op === 'isEmpty') return { OR: [{ schoolId: null }, { school: { teachers: { none: { isActive: true } } } }] };
      if (op === 'isNotEmpty') return { school: { teachers: { some: { isActive: true } } } };
      const m = nameMatch(op, v);
      return m ? { school: { teachers: { some: { isActive: true, teacher: m } } } } : null;
    } } satisfies FieldDef,
  assignedTeachers: related('assignedTeachers', 'Assigned teachers', (r) => joined(r.teacherStudentsAsStudent.map((t) => fullName(t.teacher))),
    'teacherStudentsAsStudent', { isActive: true }, (op, v) => { const m = nameMatch(op, v); return m ? { teacher: m } : null; }),
  testSubmissions: counted('testSubmissions', 'Number of test submissions', (r) => r._count.testSubmissions),
  latestTest: { key: 'latestTest', label: 'Latest test', type: 'text', value: (r: Row) => r.testSubmissions[0]?.test.title ?? null } satisfies FieldDef,
  latestTestSubject: { key: 'latestTestSubject', label: 'Latest test subject', type: 'text', value: (r: Row) => r.testSubmissions[0]?.test.discipline.name ?? null } satisfies FieldDef,
  latestTestStatus: { key: 'latestTestStatus', label: 'Latest test status', type: 'text', value: (r: Row) => r.testSubmissions[0]?.status ?? null } satisfies FieldDef,
  latestTestSubmittedAt: { key: 'latestTestSubmittedAt', label: 'Latest test submitted', type: 'date', value: (r: Row) => r.testSubmissions[0]?.lastSubmittedAt ?? null } satisfies FieldDef,
  assignmentSubmissions: counted('assignmentSubmissions', 'Number of assignments submitted', (r) => r._count.submissions),
  coursesOpened: counted('coursesOpened', 'Number of courses opened', (r) => r._count.courseEnrollments),
  achievements: related('achievements', 'Achievements', (r) => joined(r.achievements.map((a) => `${a.title} (${a.year})`)), 'achievements', { status: 'PUBLISHED' },
    (op, v) => { const c = textMatch(op, v); return c ? { title: c } : null; }),
  // Coaches and Head Coaches.
  programmesHeaded: { key: 'programmesHeaded', label: 'Programmes headed', type: 'text',
    value: (r: Row) => (r.role === 'HEAD_COACH' || r.role === 'ROF_STAFF' ? joined(r.programmeMemberships.map((m) => m.discipline.name)) : null),
    where: (op: FilterOp, v: unknown) => {
      if (op === 'isEmpty') return { OR: [{ role: { notIn: ['HEAD_COACH', 'ROF_STAFF'] } }, { programmeMemberships: { none: { isActive: true } } }] };
      if (op === 'isNotEmpty') return { role: { in: ['HEAD_COACH', 'ROF_STAFF'] }, programmeMemberships: { some: { isActive: true } } };
      const m = disciplineMatch(op, v);
      return m ? { role: { in: ['HEAD_COACH', 'ROF_STAFF'] }, programmeMemberships: { some: { isActive: true, ...m } } } : null;
    } } satisfies FieldDef,
  markingSubjects: related('markingSubjects', 'Subjects authorised to mark', (r) => joined(r.markerAuthorizations.map((m) => m.discipline.name)),
    'markerAuthorizations', { revokedAt: null }, disciplineMatch),
  marksReportSubjects: related('marksReportSubjects', 'Marks report access (subjects)', (r) => joined(r.marksReportAccess.map((m) => m.discipline.name)),
    'marksReportAccess', {}, disciplineMatch),
  restrictions: related('restrictions', 'Programme restrictions', (r) => joined(r.coachRestrictions.map((x) => `${x.discipline.name}: no ${CAPABILITY[x.capability] ?? x.capability.toLowerCase()}`)),
    'coachRestrictions', { liftedAt: null }, disciplineMatch),
  papersToMark: counted('papersToMark', 'Papers assigned to mark (open)', (r) => r._count.testMarkerAssignments),
  papersMarked: counted('papersMarked', 'Papers marked', (r) => r._count.testMarkings),
  questionsToMark: counted('questionsToMark', 'Questions authorised to mark', (r) => r._count.qmMarkerOf),
  occupation: oneField('occupation', 'Occupation (application)', 'mentorRequest', 'occupation', 'text'),
  educationLevel: oneField('educationLevel', 'Education level (application)', 'mentorRequest', 'educationLevel', 'enum', EDUCATION),
  affiliation: oneField('affiliation', 'Institution / affiliation (application)', 'mentorRequest', 'affiliation', 'text'),
  coachExperience: oneField('coachExperience', 'Years of experience (application)', 'mentorRequest', 'yearsOfExperience', 'number'),
  expertise: oneField('expertise', 'Areas of expertise (application)', 'mentorRequest', 'expertise', 'text'),
  // Teachers.
  assignedStudents: counted('assignedStudents', 'Number of assigned students', (r) => r._count.teacherStudentsAsTeacher),
  position: oneField('position', 'Position at the school (application)', 'teacherApplication', 'position', 'text'),
  teacherExperience: oneField('teacherExperience', 'Years of teaching experience (application)', 'teacherApplication', 'yearsOfExperience', 'number'),
};

/** Protected personal fields (Super Admin only; see the file header). */
const P = {
  phone: { ...text('phone', 'Phone number', 'phone'), protected: true },
  guardianPhone: { ...text('guardianPhone', "Guardian's phone", 'guardianPhone'), protected: true },
  dateOfBirth: { ...dateField('dateOfBirth', 'Date of birth', 'dateOfBirth'), protected: true },
  homeProvince: { ...text('homeProvince', 'Home province', 'homeProvince'), protected: true },
  homeDistrict: { ...text('homeDistrict', 'Home district', 'homeDistrict'), protected: true },
  homeSector: { ...text('homeSector', 'Home sector', 'homeSector'), protected: true },
  personalAccountName: bank('personalAccountName', 'Personal account name', 'personalAccountName'),
  personalBank: bank('personalBank', 'Personal bank', 'personalBankName'),
  personalAccount: bank('personalAccount', 'Personal bank account number', 'personalAccountNumber'),
  schoolAccountName: bank('schoolAccountName', 'School account name', 'schoolAccountName'),
  schoolBank: bank('schoolBank', 'School bank', 'schoolBankName'),
  schoolAccount: bank('schoolAccount', 'School bank account number', 'schoolAccountNumber'),
};

export type SourceGroup = 'People' | 'Schools' | 'Learning' | 'Applications' | 'Camps' | 'Administration';

export interface SourceDef {
  key: string;
  label: string;
  group: SourceGroup;
  /** The table (Prisma model) the rows come from. */
  model: string;
  /** What is read of each row. */
  select: object;
  /** Which rows of the table. */
  rows: object;
  /**
   * "people": each viewer within their own scope of accounts; "admin": Administrators only; "submissions": test answers —
   * Administrators all, a Head Coach the subjects of their programmes, a Teacher the students of their schools, a Coach
   * (owner 2026-11-29: blind marking off) the subjects of their programmes or that they mark; a Student never.
   */
  scope: 'people' | 'admin' | 'submissions';
  /** Fields the summary counts by (keys of `fields`), in order. */
  summary?: readonly string[];
  /** Only the Super Admin may use this source (e.g. banking information). */
  superAdminOnly?: boolean;
  /** The order when the report has none (then by the key column). */
  defaultOrder: object[];
  /** The table's key column (default "id"): the last sort key, so pages never overlap. */
  idField?: string;
  fields: readonly FieldDef[];
}

const COMMON = [
  F.fullName, F.firstName, F.lastName, F.username, F.email, F.accountStatus, F.registeredAt, C.activatedAt, F.lastLoginAt, F.neverLoggedIn,
  C.signInMethod, C.hasPicture, F.country, F.gender, C.programmes,
];
const PERSONAL = [P.phone, P.dateOfBirth, P.homeProvince, P.homeDistrict, P.homeSector];
const BANK = [P.personalAccountName, P.personalBank, P.personalAccount, P.schoolAccountName, P.schoolBank, P.schoolAccount];
/** Every account's own school (students; any account in "All users"). */
const OWN_SCHOOL = [F.school, C.schoolCode, F.province, F.district, C.schoolSector, C.schoolCell, C.schoolVillage, C.schoolOwnership];
const people = (key: string, label: string, rows: Prisma.UserWhereInput, fields: readonly FieldDef[]): SourceDef => ({
  key, label, group: 'People', model: 'user', select: ROW_SELECT, rows, scope: 'people',
  defaultOrder: [{ lastName: 'asc' }, { firstName: 'asc' }], fields,
});

export const SOURCES: Readonly<Record<string, SourceDef>> = {
  STUDENTS: people('STUDENTS', 'Students', { role: 'STUDENT' },
    [...COMMON, ...OWN_SCHOOL, C.schoolMembership, C.schoolPrimaryTeacher, C.schoolTeachers, C.assignedTeachers, F.grade, F.olympiadLevel, F.subjects,
      C.testSubmissions, C.latestTest, C.latestTestSubject, C.latestTestStatus, C.latestTestSubmittedAt, C.assignmentSubmissions, C.coursesOpened,
      C.points, C.problemsSolved, C.achievements, ...PERSONAL, P.guardianPhone]),
  COACHES: people('COACHES', 'Coaches and Head Coaches', { role: { in: ['MENTOR', 'HEAD_COACH', 'ROF_STAFF'] } },
    [...COMMON, F.role, C.programmesHeaded, F.subjects, C.markingSubjects, C.marksReportSubjects, C.restrictions, F.coachCourses, F.coachAssignments,
      C.papersToMark, C.papersMarked, C.questionsToMark, C.occupation, C.educationLevel, C.affiliation, C.coachExperience, C.expertise, ...PERSONAL, ...BANK]),
  TEACHERS: people('TEACHERS', 'Teachers', { role: 'TEACHER' }, [
    ...COMMON, F.primaryTeacher, F.primarySchool, F.teacherSchools, F.teacherSchoolCodes, F.teacherProvince, F.teacherDistrict, F.teacherSector, F.subjects,
    C.assignedStudents, C.position, C.teacherExperience, ...PERSONAL, ...BANK]),
  USERS: people('USERS', 'All users', {}, [...COMMON, F.role, ...OWN_SCHOOL, C.points, ...PERSONAL, ...BANK]),
  ...ADMIN_SOURCES,
  ...SUBMISSION_SOURCES,
  ...CAMP_SOURCES,
};

export const FILTER_OPS: readonly FilterOp[] = ['eq', 'neq', 'in', 'contains', 'gte', 'lte', 'isEmpty', 'isNotEmpty'];

export interface ReportDefinition {
  source: string;
  columns: string[];
  filters: Array<{ field: string; op: FilterOp; value?: unknown }>;
  sort: Array<{ field: string; dir: 'asc' | 'desc' }>;
}

/**
 * Problems of a report definition (empty: valid): known source, its fields only, filterable / sortable ones. With the
 * author's role: a source for Administrators only, and protected fields only for the Super Admin.
 */
/**
 * Which protected fields a viewer may use: 'all' (the Super Admin), 'personal' (Administrators, owner 2027-01-01: date of
 * birth, phone numbers, home place — not bank details or parental forms) or 'none' (anyone else).
 */
export type ProtectedAccess = 'all' | 'personal' | 'none';
export const mayUseField = (f: FieldDef, access: ProtectedAccess): boolean =>
  !f.protected || access === 'all' || (access === 'personal' && !f.superAdminField);
const accessOfRole = (role: string | undefined): ProtectedAccess => (role === 'SUPER_ADMIN' ? 'all' : role === 'ADMIN' ? 'personal' : 'none');

export function definitionProblems(d: ReportDefinition, role?: string): string[] {
  const src = SOURCES[d.source];
  if (!src) return [`unknown source ${d.source}`];
  const field = (k: string) => src.fields.find((f) => f.key === k);
  const out: string[] = [];
  if (role !== undefined) {
    if (src.superAdminOnly && role !== 'SUPER_ADMIN') out.push(`${src.label}: only the Super Admin can use this data`);
    else if (src.scope === 'admin' && role !== 'ADMIN' && role !== 'SUPER_ADMIN') out.push(`${src.label}: only Administrators can use this data`);
    const used = new Set([...d.columns, ...d.filters.map((f) => f.field), ...d.sort.map((s) => s.field)]);
    const access = accessOfRole(role);
    for (const k of used) {
      const f = field(k);
      if (f && !mayUseField(f, access)) out.push(`${f.label}: ${f.superAdminField ? 'only the Super Admin can add this data' : 'only Administrators can add personal data'}`);
    }
  }
  if (!d.columns.length) out.push('choose at least one column');
  for (const c of d.columns) if (!field(c)) out.push(`unknown column ${c}`);
  if (new Set(d.columns).size !== d.columns.length) out.push('a column appears twice');
  for (const f of d.filters) {
    const def = field(f.field);
    if (!def?.where) out.push(`${f.field} cannot be filtered`);
    else if (!FILTER_OPS.includes(f.op) || filterWhere(def, f.op, f.value) === null) out.push(`${f.field}: the condition ${f.op} with this value is not supported`);
  }
  for (const s of d.sort) if (!field(s.field)?.orderBy) out.push(`${s.field} cannot be sorted`);
  return out;
}

/** Most values one text filter may list. */
export const MAX_FILTER_VALUES = 1000;

/**
 * Several values in one text filter (owner 2026-12-01: "filter the schools based on their codes … put many codes"; also
 * "byimana,hope"): separated by commas, semicolons or new lines. "is" / "contains" match ANY of them, "is not" none of
 * them. One value, or a field that is not text: the field's own condition, unchanged. null: not supported.
 */
export function splitFilterValues(v: unknown): string[] | null {
  if (typeof v !== 'string' || !/[,;\n]/.test(v)) return null;
  return [...new Set(v.split(/[,;\r\n]+/).map((x) => x.trim()).filter(Boolean))];
}
export function filterWhere(def: FieldDef, op: FilterOp, v: unknown): object | null {
  if (!def.where) return null;
  const list = def.type === 'text' && (op === 'eq' || op === 'contains' || op === 'neq') ? splitFilterValues(v) : null;
  if (!list) return def.where(op, v);
  if (list.length === 0 || list.length > MAX_FILTER_VALUES) return null;
  if (list.length === 1) return def.where(op, list[0]);
  const parts = list.map((x) => def.where!(op, x));
  if (parts.some((p) => p === null)) return null;
  return op === 'neq' ? { AND: parts } : { OR: parts };
}

/**
 * A search over a report's rows (owner 2026-12-26: "on the report I should be able to search anyone"): every word must
 * appear in one of the source's text fields (first name, last name, school, username…; protected and staff-only fields
 * are never searched), so "Aline UWASE" finds Aline UWASE. Null: nothing to search.
 */
export function searchWhere(d: ReportDefinition, search: string | undefined): object | null {
  const words = (search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length) return null;
  const fields = SOURCES[d.source].fields.filter((f) => f.type === 'text' && !!f.where && !f.protected && !f.staffOnly);
  const perWord = words.map((w) => fields.map((f) => f.where!('contains', w)).filter((x): x is object => x !== null));
  if (perWord.some((parts) => !parts.length)) return { AND: [{ OR: [] }] };
  return { AND: perWord.map((parts) => ({ OR: parts })) };
}

/** The where clause of a (valid) definition, inside the viewer's scope. */
export function definitionWhere(d: ReportDefinition, scope: object): object {
  const src = SOURCES[d.source];
  const field = (k: string) => src.fields.find((f) => f.key === k)!;
  return { AND: [src.rows, scope, ...d.filters.map((f) => filterWhere(field(f.field), f.op, f.value)!)] };
}

/** The order of a (valid) definition; the source's default order, then id. */
export function definitionOrder(d: ReportDefinition): object[] {
  const src = SOURCES[d.source];
  const by = d.sort.flatMap((s) => src.fields.find((f) => f.key === s.field)!.orderBy!(s.dir));
  return [...(by.length ? by : src.defaultOrder), { [src.idField ?? 'id']: 'asc' }];
}

/** Whether the definition shows protected (personal) fields this access may see: columns, filters or sort. */
export function usesProtected(d: ReportDefinition, access: ProtectedAccess = 'all'): boolean {
  const src = SOURCES[d.source];
  const keys = [...d.columns, ...d.filters.map((f) => f.field), ...d.sort.map((s) => s.field)];
  return keys.some((k) => { const f = src?.fields.find((x) => x.key === k); return !!f?.protected && mayUseField(f, access); });
}

/**
 * A row's cells for the chosen columns (dates as ISO text). The protected columns this `access` may not use are blank; `showStaff` false (anyone but Administrators, Head Coaches and Coaches): the staff-only ones too.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each source reads its own table's row
export function cells(d: ReportDefinition, r: any, access: ProtectedAccess = 'none', showStaff = false): Array<string | number | boolean | null> {
  const src = SOURCES[d.source];
  return d.columns.map((c) => {
    const f = src.fields.find((x) => x.key === c)!;
    if (!mayUseField(f, access) || (f.staffOnly && !showStaff)) return null;
    const v = f.value(r);
    return v instanceof Date ? v.toISOString() : v;
  });
}
