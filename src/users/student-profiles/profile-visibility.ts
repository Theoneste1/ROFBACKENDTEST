/**
 * Student public profiles (owner 2026-11-29): who sees which optional part of a student's profile.
 *
 * Each optional part has a visibility the student chooses (StudentProfileSettings; no row = the defaults):
 *   STUDENTS  other signed-in students see it (and staff who may view the student);
 *   STAFF     only staff who may view the student (Teachers, Coaches, Head Coaches in their existing scope; Administrators);
 *   HIDDEN    only the student and Administrators.
 * Protective defaults: the real name HIDDEN (another student sees the username, owner 2026-11-28), every other optional
 * part STAFF, and the profile NOT discoverable in the student search.
 * A safeguarding lock (staff) caps everything at STAFF for other students and removes the profile from the search.
 * The username, the Olympiad programmes and the Olympiad level are always shown to anyone who may view the profile.
 * Never shown to another student, whatever the settings: marks, results, answers, feedback, marking history, contact
 * details, date of birth, account or login data — those fields are never selected for a profile at all.
 */
import type { Prisma } from '../../generated/prisma/client.js';

export type Visibility = 'STUDENTS' | 'STAFF' | 'HIDDEN';
export type ProfileField = 'name' | 'picture' | 'school' | 'bio' | 'achievements' | 'history';
/** Who is looking: the student, an Administrator, staff who may view the student, or another student. */
export type ViewerKind = 'self' | 'admin' | 'staff' | 'student';

export const PROFILE_FIELDS: readonly ProfileField[] = ['name', 'picture', 'school', 'bio', 'achievements', 'history'];

export interface EffectiveSettings {
  bio: string | null;
  visibility: Record<ProfileField, Visibility>;
  discoverable: boolean;
  locked: boolean;
  lockReason: string | null;
}

export const DEFAULT_VISIBILITY: Readonly<Record<ProfileField, Visibility>> = {
  name: 'HIDDEN', picture: 'STAFF', school: 'STAFF', bio: 'STAFF', achievements: 'STAFF', history: 'STAFF',
};

export const SETTINGS_SELECT = {
  bio: true, showName: true, showPicture: true, showSchool: true, showBio: true, showAchievements: true, showHistory: true,
  discoverable: true, lockedAt: true, lockReason: true,
} as const satisfies Prisma.StudentProfileSettingsSelect;

type SettingsRow = Prisma.StudentProfileSettingsGetPayload<{ select: typeof SETTINGS_SELECT }>;

/** The settings in force (the defaults when the student has never saved any). */
export function effectiveSettings(row: SettingsRow | null | undefined): EffectiveSettings {
  if (!row) return { bio: null, visibility: { ...DEFAULT_VISIBILITY }, discoverable: false, locked: false, lockReason: null };
  return {
    bio: row.bio,
    visibility: {
      name: row.showName, picture: row.showPicture, school: row.showSchool, bio: row.showBio,
      achievements: row.showAchievements, history: row.showHistory,
    },
    discoverable: row.discoverable && row.lockedAt === null,
    locked: row.lockedAt !== null,
    lockReason: row.lockReason,
  };
}

/** Whether this viewer sees this part. A lock caps every part at STAFF for other students. */
export function canSee(viewer: ViewerKind, field: ProfileField, s: EffectiveSettings): boolean {
  if (viewer === 'self' || viewer === 'admin') return true;
  const v = s.visibility[field];
  if (viewer === 'staff') return v === 'STUDENTS' || v === 'STAFF';
  return v === 'STUDENTS' && !s.locked;
}

/** The column names of StudentProfileSettings for each part. */
export const VISIBILITY_COLUMN: Readonly<Record<ProfileField, 'showName' | 'showPicture' | 'showSchool' | 'showBio' | 'showAchievements' | 'showHistory'>> = {
  name: 'showName', picture: 'showPicture', school: 'showSchool', bio: 'showBio', achievements: 'showAchievements', history: 'showHistory',
};

/**
 * Every key a profile response may carry (anything else is a bug and is refused before it leaves): see the file header
 * for what is never selected. Checked recursively by assertProfileWhitelist.
 */
const ALLOWED_KEYS = new Set([
  'id', 'username', 'displayName', 'nameHidden', 'avatarUrl', 'bio', 'status', 'school', 'name', 'district', 'programmes',
  'level', 'code', 'achievements', 'history', 'title', 'description', 'kind', 'programme', 'year', 'round', 'source',
  'hidden', 'picture', 'profile', 'academic', 'viewer', 'locked', 'discoverable', 'visibility', 'settings', 'lockReason',
]);

/** Refuses (throws) when a profile response would carry any key outside the whitelist. */
export function assertProfileWhitelist(value: unknown, path = 'profile'): void {
  if (Array.isArray(value)) { value.forEach((v, i) => assertProfileWhitelist(v, `${path}[${i}]`)); return; }
  if (value === null || typeof value !== 'object' || value instanceof Date) return;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!ALLOWED_KEYS.has(k)) throw new Error(`Student profile response carries a field outside the whitelist: ${path}.${k}`);
    if (k === 'visibility' || k === 'hidden') continue;
    assertProfileWhitelist(v, `${path}.${k}`);
  }
}
