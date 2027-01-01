import { describe, expect, it } from 'vitest';
import { personNameWhere } from './report-names.js';
import { filterWhere, SOURCES } from './report-sources.js';

const ins = { mode: 'insensitive' };
const word = (w: string) => ({ OR: [{ firstName: { contains: w, ...ins } }, { lastName: { contains: w, ...ins } }] });

describe('report name filters (owner 2027-01-01)', () => {
  it('a full name: every word in the first or last name, any order', () => {
    expect(personNameWhere('HIRWA Nkindi Paula')).toEqual({ AND: [word('HIRWA'), word('Nkindi'), word('Paula')] });
    expect(personNameWhere('  Aline ')).toEqual(word('Aline'));
  });

  it('a list of full names in the Full name filter: any of them, each by all its words', () => {
    const fullName = SOURCES.STUDENTS.fields.find((f) => f.key === 'fullName')!;
    expect(filterWhere(fullName, 'contains', 'HIRWA Nkindi Paula,\nRWEMA Serge,')).toEqual({
      OR: [{ AND: [word('HIRWA'), word('Nkindi'), word('Paula')] }, { AND: [word('RWEMA'), word('Serge')] }],
    });
    // "is" works as "contains" (a full name never equals one column).
    expect(filterWhere(fullName, 'eq', 'RWEMA Serge')).toEqual({ AND: [word('RWEMA'), word('Serge')] });
  });
});

describe('the Student name filter of the camp and test reports (owner 2027-01-01)', () => {
  it('every word of each listed name, in the student\'s first or last name', async () => {
    const { CAMP_SOURCES } = await import('./report-sources-camp.js');
    const f = CAMP_SOURCES.CAMP_INVITATIONS.fields.find((x) => x.key === 'studentName')!;
    expect(filterWhere(f, 'contains', 'BATONI Huru Bliss; SHEJA Annaelle')).toEqual({
      OR: [{ student: { AND: [word('BATONI'), word('Huru'), word('Bliss')] } }, { student: { AND: [word('SHEJA'), word('Annaelle')] } }],
    });
    expect(f.where!('isEmpty', null)).not.toBeNull();
  });
});
