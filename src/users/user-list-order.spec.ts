/** The Users list order and its Date of birth / Age columns (owner 2026-12-15: spot adults registered as students). */
import { TABLES } from '../table-layouts/table-columns.js';
import { userListOrder } from './users.service.js';

describe('Users list: date of birth', () => {
  it('sorting by date of birth: oldest first by default, accounts without one last, then by name', () => {
    expect(userListOrder({ sort: 'dateOfBirth' })).toEqual([{ dateOfBirth: { sort: 'asc', nulls: 'last' } }, { lastName: 'asc' }, { id: 'asc' }]);
    expect(userListOrder({ sort: 'dateOfBirth', order: 'desc' })[0]).toEqual({ dateOfBirth: { sort: 'desc', nulls: 'last' } });
  });
  it('every user table offers Date of birth and Age; students see the date by default', () => {
    for (const [table, cols] of Object.entries(TABLES)) {
      expect([table, cols.some((c) => c.key === 'dateOfBirth'), cols.some((c) => c.key === 'age')]).toEqual([table, true, true]);
    }
    expect(TABLES['users.students'].find((c) => c.key === 'dateOfBirth')).toMatchObject({ label: 'Date of birth', defaultVisible: true });
    expect(TABLES['users.teachers'].find((c) => c.key === 'dateOfBirth')?.defaultVisible).toBe(false);
  });
});
