/** December Camp report (owner 2026-12-26): the uploaded parental form as a link to the LMS page that opens it. */
import { CAMP_SOURCES } from './report-sources-camp.js';

describe('December Camp report: the parental form file', () => {
  const field = CAMP_SOURCES.CAMP_INVITATIONS.fields.find((f) => f.key === 'parentalFormFile')!;
  it('a link to the LMS page when uploaded, empty otherwise; personal data (the Super Admin adds it)', () => {
    expect(field).toMatchObject({ label: 'Parental form (file)', protected: true });
    expect(field.value({ id: 'inv-1', consentFileId: 'file-1' })).toMatch(/^https:\/\/\S+\/admin\/camp-files\/parental-form\/inv-1$/);
    expect(field.value({ id: 'inv-2', consentFileId: null })).toBeNull();
  });
  it('filterable by uploaded or not', () => {
    expect(field.where!('isNotEmpty', null)).toEqual({ consentFileId: { not: null } });
    expect(field.where!('isEmpty', null)).toEqual({ consentFileId: null });
    expect(field.where!('contains', 'x')).toBeNull();
  });
});
