import { describe, expect, it } from 'vitest';
import { ADMIN_SOURCES } from './report-sources-admin.js';

/** Owner 2027-01-01: every camper's final marks with the camp they attended, in the Test results report. */
describe('Test results: the camp of each result', () => {
  const src = ADMIN_SOURCES.TEST_RESULTS;
  const field = (k: string) => src.fields.find((f) => f.key === k)!;
  const row = { student: { campInvitations: [{ response: 'ATTENDING', camp: { campName: 'December Camp 2026' }, discipline: { name: 'Physics' } }] } };

  it('shows the camp and the answer', () => {
    expect(field('camp').value(row)).toBe('December Camp 2026 - Physics');
    expect(field('campAnswer').value(row)).toBe('December Camp 2026 - Physics: Coming');
    expect(field('camp').value({ student: { campInvitations: [] } })).toBeNull();
  });

  it('filters by camp name and by having a camp (published invitations only)', () => {
    expect(field('camp').where!('contains', 'Physics')).toEqual({
      student: { campInvitations: { some: { status: 'PUBLISHED', OR: [{ camp: { campName: { contains: 'Physics', mode: 'insensitive' } } }, { discipline: { name: { contains: 'Physics', mode: 'insensitive' } } }] } } },
    });
    expect(field('camp').where!('isNotEmpty', null)).toEqual({ student: { campInvitations: { some: { status: 'PUBLISHED' } } } });
  });
});
