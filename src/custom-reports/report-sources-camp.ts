/**
 * December Camp report (owner 2026-12-25: "all the students for the camp, all the required fields, so I can filter"):
 * one row per camp invitation — the student, their school, the camp, the invitation, the student's answer, the arrival,
 * the contacts given on the answer form and the parental form. Scope "admin": Administrators and the Super Admin only.
 * Archived accounts are never listed (owner 2026-12-23). Phone numbers, the date of birth (and age) and the home place
 * are protected fields (the Super Admin only; see report-sources.ts).
 */
import { CampInvitationResponse, CampInvitationStatus, Gender, GradeLevel } from '../generated/prisma/enums.js';
import { NOT_ARCHIVED } from '../users/not-archived.js';
import { OFFICIAL_SITE_URL, emailSiteUrl } from '../email/email-brand.js';
import type { FieldDef, FilterOp, SourceDef } from './report-sources.js';
import { choiceField, dateField, numField, pathField, personFields, textField, vals } from './report-sources-admin.js';

/** Age in whole years on today's date (from the date of birth). */
function ageOf(dob: Date | null | undefined): number | null {
  if (!dob) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  return age;
}

/** The parental form: uploaded or not (filterable). */
const consentUploaded: FieldDef = {
  key: 'consentUploaded', label: 'Parental form uploaded', type: 'boolean',
  value: (r) => !!r.consentFileId,
  where: (op: FilterOp, v: unknown) => {
    if (op !== 'eq' || (v !== true && v !== false && v !== 'true' && v !== 'false')) return null;
    return v === true || v === 'true' ? { consentFileId: { not: null } } : { consentFileId: null };
  },
  orderBy: (dir) => [{ consentUploadedAt: { sort: dir, nulls: 'last' } }],
};

/** The words people read (the filter keeps the codes; the website shows the same words). */
export const ANSWER_WORDS: Record<string, string> = { PENDING: 'No answer yet', ATTENDING: 'Coming', DECLINED: 'Not coming' };
export const STATUS_WORDS: Record<string, string> = { ASSIGNED: 'Selected, not sent', QUEUED: 'Being sent', PUBLISHED: 'Sent' };

/** The files a December Camp report links to (owner 2026-12-26: the parental forms and the letters). */
export type CampFileKind = 'parental-form' | 'letter';
export const CAMP_FILE_COLUMN: Record<CampFileKind, string> = { 'parental-form': 'parentalFormFile', letter: 'invitationLetter' };
/**
 * The role-neutral LMS page that opens a file of an invitation. A saved report's rows add `?report=<id>`
 * (withReport): anyone the report is shared with opens the files of its own rows through it.
 */
export const campFileLink = (kind: CampFileKind, invitationId: string) =>
  `${(emailSiteUrl(process.env.APP_URL) ?? OFFICIAL_SITE_URL).replace(/\/+$/, '')}/camp-files/${kind}/${invitationId}`;
export const parentalFormLink = (invitationId: string) => campFileLink('parental-form', invitationId);
/** A cell of a saved report: its camp-file links carry the report, so those it is shared with can open them. */
export const withReport = (v: string | number | boolean | null, reportId: string) =>
  typeof v === 'string' && /^https?:\/\/\S+\/camp-files\/(parental-form|letter)\/[\w-]+$/.test(v) ? `${v}?report=${reportId}` : v;

/** The invitation letter as a link, once sent (owner 2026-12-26). */
const invitationLetter: FieldDef = {
  key: 'invitationLetter', label: 'Invitation letter', type: 'text',
  value: (r) => (r.status === 'PUBLISHED' ? campFileLink('letter', r.id) : null),
  where: (op: FilterOp) => (op === 'isEmpty' ? { status: { not: 'PUBLISHED' } } : op === 'isNotEmpty' ? { status: 'PUBLISHED' } : null),
};

/** The uploaded parental form as a link (owner 2026-12-26: "on the report, I want also to access the file uploaded"). */
const parentalFormFile: FieldDef = {
  key: 'parentalFormFile', label: 'Parental form (file)', type: 'text', protected: true, superAdminField: true,
  value: (r) => (r.consentFileId ? parentalFormLink(r.id) : null),
  where: (op: FilterOp) => (op === 'isEmpty' ? { consentFileId: null } : op === 'isNotEmpty' ? { consentFileId: { not: null } } : null),
};

const yesNo = (key: string, label: string, path: readonly string[]) => pathField({ key, label, path, type: 'boolean' });
const secret = (key: string, label: string, path: readonly string[]) => pathField({ key, label, path, type: 'text', nullable: true, protected: true });

export const CAMP_SOURCES: Readonly<Record<string, SourceDef>> = {
  CAMP_INVITATIONS: {
    key: 'CAMP_INVITATIONS', label: 'December Camp: invited students', group: 'Camps', model: 'campInvitation', scope: 'admin',
    rows: { student: NOT_ARCHIVED },
    select: {
      id: true, status: true, assignedAt: true, referenceNumber: true, publishedAt: true, studentEmail: true, stream: true,
      resendCount: true, reminderCount: true, lastReminderAt: true,
      response: true, respondedAt: true, responseCount: true, declineReason: true, confirmedSelection: true, notes: true,
      arrivalDate: true, arrivalTime: true, arrivalPeriod: true, contactPhone: true, guardianName: true, guardianPhone: true,
      consentFileId: true, consentUploadedAt: true,
      student: {
        select: {
          firstName: true, lastName: true, username: true, email: true, gender: true, gradeLevel: true, division: { select: { name: true } },
          phone: true, guardianPhone: true, dateOfBirth: true, homeProvince: true, homeDistrict: true, homeSector: true,
        },
      },
      school: { select: { name: true, code: true, province: true, district: true, sector: true } },
      camp: { select: { campName: true, year: true, campDates: true, venue: true, reportingDate: true, reportingTime: true } },
      discipline: { select: { name: true } },
    },
    defaultOrder: [{ discipline: { name: 'asc' } }, { student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
    summary: ['subject', 'response', 'status', 'consentUploaded', 'schoolDistrict', 'studentGender'],
    fields: [
      // ── Student ──
      personFields('student', 'Student')[0],
      textField('studentFirstName', 'First name', ['student', 'firstName']),
      textField('studentLastName', 'Last name', ['student', 'lastName']),
      textField('studentUsername', 'Username', ['student', 'username']),
      textField('studentEmail', 'Student e-mail', ['student', 'email']),
      choiceField('studentGender', 'Gender', ['student', 'gender'], vals(Gender), true),
      pathField({ key: 'dateOfBirth', label: 'Date of birth', path: ['student', 'dateOfBirth'], type: 'date', nullable: true, protected: true }),
      pathField({ key: 'age', label: 'Age', path: ['student', 'dateOfBirth'], type: 'number', protected: true, filterable: false, sortable: false, display: (r) => ageOf(r.student?.dateOfBirth) }),
      secret('studentPhone', 'Student phone (account)', ['student', 'phone']),
      secret('familyPhone', 'Close-family phone (account)', ['student', 'guardianPhone']),
      secret('homeProvince', 'Home province', ['student', 'homeProvince']),
      secret('homeDistrict', 'Home district', ['student', 'homeDistrict']),
      secret('homeSector', 'Home sector', ['student', 'homeSector']),
      choiceField('studentClass', 'Class', ['student', 'gradeLevel'], vals(GradeLevel), true),
      textField('olympiadLevel', 'Olympiad level', ['student', 'division', 'name'], false, 2),
      // ── School ──
      textField('school', 'School', ['school', 'name'], false, 1),
      textField('schoolCode', 'School code', ['school', 'code'], true, 1),
      textField('schoolProvince', 'School province', ['school', 'province'], true, 1),
      textField('schoolDistrict', 'School district', ['school', 'district'], true, 1),
      textField('schoolSector', 'School sector', ['school', 'sector'], true, 1),
      // ── Camp ──
      textField('subject', 'Subject (camp)', ['discipline', 'name']),
      textField('camp', 'Camp', ['camp', 'campName']),
      numField('campYear', 'Camp year', ['camp', 'year']),
      textField('campDates', 'Camp dates', ['camp', 'campDates']),
      textField('venue', 'Venue', ['camp', 'venue']),
      textField('reportingDate', 'Reporting date', ['camp', 'reportingDate']),
      // ── Invitation ──
      textField('reference', 'Reference number', ['referenceNumber'], true),
      invitationLetter,
      pathField({ key: 'status', label: 'Invitation status', path: ['status'], type: 'enum', values: vals(CampInvitationStatus), display: (r) => STATUS_WORDS[r.status] ?? r.status }),
      dateField('selectedAt', 'Selected on', ['assignedAt']),
      dateField('sentAt', 'Invitation sent on', ['publishedAt'], true),
      textField('invitationEmail', 'Invitation sent to (e-mail)', ['studentEmail'], true),
      textField('stream', 'Stream', ['stream'], true),
      numField('resent', 'Times resent', ['resendCount']),
      numField('reminders', 'Reminders sent', ['reminderCount']),
      dateField('lastReminderAt', 'Last reminder', ['lastReminderAt'], true),
      // ── Answer ──
      pathField({ key: 'response', label: 'Answer (coming?)', path: ['response'], type: 'enum', values: vals(CampInvitationResponse), display: (r) => ANSWER_WORDS[r.response] ?? r.response }),
      dateField('respondedAt', 'Answered on', ['respondedAt'], true),
      numField('answerChanges', 'Times answered', ['responseCount']),
      textField('declineReason', 'Reason for not coming', ['declineReason'], true),
      yesNo('confirmedSelection', 'Confirmed the selection', ['confirmedSelection']),
      textField('notes', 'Notes from the student', ['notes'], true),
      // ── Arrival ──
      textField('arrivalDate', 'Arrival date', ['arrivalDate'], true),
      textField('arrivalTime', 'Arrival time', ['arrivalTime'], true),
      textField('arrivalPeriod', 'Arrival period', ['arrivalPeriod'], true),
      // ── Contacts given on the answer form ──
      secret('contactPhone', 'Contact phone (answer form)', ['contactPhone']),
      textField('guardianName', 'Parent / guardian name', ['guardianName'], true),
      secret('guardianPhone', 'Parent / guardian phone', ['guardianPhone']),
      // ── Parental form ──
      consentUploaded,
      parentalFormFile,
      dateField('consentUploadedAt', 'Parental form uploaded on', ['consentUploadedAt'], true),
    ],
  },
};
