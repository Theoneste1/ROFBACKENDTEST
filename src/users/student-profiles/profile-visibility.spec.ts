import { describe, expect, it } from 'vitest';

import { DEFAULT_VISIBILITY, PROFILE_FIELDS, assertProfileWhitelist, canSee, effectiveSettings } from './profile-visibility.js';

const row = (over: Record<string, unknown> = {}) => ({
  bio: 'Hi', showName: 'STUDENTS', showPicture: 'STUDENTS', showSchool: 'STAFF', showBio: 'HIDDEN', showAchievements: 'STUDENTS', showHistory: 'STAFF',
  discoverable: true, lockedAt: null, lockReason: null, ...over,
}) as never;

describe('student public profiles — visibility (owner 2026-11-29)', () => {
  it('protective defaults: the name hidden, everything else staff only, not discoverable', () => {
    const d = effectiveSettings(null);
    expect(DEFAULT_VISIBILITY.name).toBe('HIDDEN');
    for (const f of PROFILE_FIELDS.filter((x) => x !== 'name')) expect(d.visibility[f]).toBe('STAFF');
    expect(d.discoverable).toBe(false);
    for (const f of PROFILE_FIELDS) expect(canSee('student', f, d)).toBe(false);
  });

  it('STUDENTS: students and staff; STAFF: staff only; HIDDEN: only the student and Administrators', () => {
    const s = effectiveSettings(row());
    expect([canSee('student', 'name', s), canSee('staff', 'name', s)]).toEqual([true, true]);
    expect([canSee('student', 'school', s), canSee('staff', 'school', s)]).toEqual([false, true]);
    expect([canSee('student', 'bio', s), canSee('staff', 'bio', s), canSee('admin', 'bio', s), canSee('self', 'bio', s)]).toEqual([false, false, true, true]);
  });

  it('a safeguarding lock hides every optional part from students and removes the profile from the search', () => {
    const s = effectiveSettings(row({ lockedAt: new Date(), lockReason: 'Safeguarding' }));
    expect(s.discoverable).toBe(false);
    for (const f of PROFILE_FIELDS) expect(canSee('student', f, s)).toBe(false);
    expect(canSee('staff', 'name', s)).toBe(true);
  });

  it('a response carrying anything outside the whitelist (marks, e-mail, date of birth…) is refused', () => {
    expect(() => assertProfileWhitelist({ id: 'x', profile: { username: 'u' } })).not.toThrow();
    for (const bad of ['email', 'marks', 'dateOfBirth', 'phone', 'passwordHash', 'totalMarks', 'feedback']) {
      expect(() => assertProfileWhitelist({ id: 'x', profile: { [bad]: 1 } })).toThrow(/outside the whitelist/);
    }
  });
});
