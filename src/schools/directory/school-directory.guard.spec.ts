/**
 * School directory S1 guards (owner-approved 2026-11-11), checked on the source code:
 *
 *   1. Contacts are read and written only by SchoolDirectoryDataService (Administrator routes).
 *      Public search, registration, the deprecated /schools routes, reports and every CSV export
 *      never select them (decisions 3 and D6: no contacts in exports, Super Admins included).
 *   2. Every file that writes a school or its directory data takes the directory lock (D1), so a
 *      directory sync (exclusive) never runs alongside a school write.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

const SRC = join(__dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : files(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.testing.ts') ? [path] : [];
  });
}
const rel = (f: string) => relative(SRC, f).split(sep).join('/');

const READS_CONTACTS = /\.schoolContact\.|\bcontacts\s*:\s*(true|\{)|"SchoolContact"/;
const WRITES_SCHOOL_DATA = /\.(school|schoolContact|schoolEducationLevel|schoolProgramme|schoolExternalId|schoolSourceRecord)\.(create|createMany|createManyAndReturn|upsert|update|updateMany|delete|deleteMany)\s*\(|(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"School(Contact|EducationLevel|Programme|ExternalId|SourceRecord)?"/i;

describe('school directory guards (S1)', () => {
  it('contacts: SchoolDirectoryDataService reads and writes them; the sync comparison (S2a) only reads them; the sync apply (S2b) only adds them (ADMIN_ONLY, unverified, masked in its audit); the sync reports mask them', () => {
    expect(files(SRC).filter((f) => READS_CONTACTS.test(readFileSync(f, 'utf8'))).map(rel)).toEqual([
      'camp-invitations/camp-invitations.service.ts',
      'predefined-emails/predefined-emails.service.ts',
      'schools/admin-schools.service.ts', 'schools/directory/school-directory-data.service.ts', 'schools/sync/review/school-sync-apply.service.ts',
      'schools/sync/sync-compare.ts',
    ]);
    // Predefined e-mails (owner 2026-12-09: "if I choose a specific school, I should be able to see their email before
    // sending"): a sender an Administrator chose reads a school's E-MAIL contacts only — never a phone — and never writes one.
    const predefined = readFileSync(join(SRC, 'predefined-emails/predefined-emails.service.ts'), 'utf8');
    expect(predefined).not.toMatch(/\.schoolContact\./);
    // A school's addresses, the school list's count, and the "All schools in the directory" group (owner 2026-12-09).
    expect(predefined.match(/contacts: \{ where: \{ type: 'EMAIL', removedAt: null \}/g)).toHaveLength(3);
    expect(predefined).not.toMatch(/type: 'PHONE'/);
    // Camp invitations (owner 2026-12-10, "Cc: Head of School"): a copy of a student's letter goes to the school's own
    // address — the E-MAIL contacts only, read through the school, never a phone, never written.
    const camp = readFileSync(join(SRC, 'camp-invitations/camp-invitations.service.ts'), 'utf8');
    expect(camp).not.toMatch(/\.schoolContact\./);
    expect(camp.match(/contacts: \{ where: \{ type: 'EMAIL', removedAt: null \}/g)).toHaveLength(1);
    expect(camp).not.toMatch(/type: 'PHONE'/);
    // The school list (owner 2026-11-23) only FILTERS by contacts (where: { contacts: { some / none } }): it never reads,
    // selects, includes or returns a contact value.
    const list = readFileSync(join(SRC, 'schools/admin-schools.service.ts'), 'utf8');
    expect(list).not.toMatch(/\.schoolContact\./);
    expect(list).not.toMatch(/contacts:\s*(true|\{\s*(select|where|orderBy|take))/);
    expect(list.match(/contacts: \{/g)).toEqual(['contacts: {', 'contacts: {']);
    const compare = readFileSync(join(SRC, 'schools/sync/sync-compare.ts'), 'utf8');
    expect(compare).not.toMatch(/\.schoolContact\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/);
    expect(compare).toContain('schoolContact.findMany({ where: { removedAt: null }, select: { schoolId: true, type: true, value: true } })');
    const apply = readFileSync(join(SRC, 'schools/sync/review/school-sync-apply.service.ts'), 'utf8');
    expect(apply.match(/\.schoolContact\.[a-zA-Z]+\s*\(/g)).toEqual(['.schoolContact.createMany(']);
    expect(apply).toContain("masked: maskContact(v.type, v.value), visibility: 'ADMIN_ONLY', verified: false");
    const sync = readFileSync(join(SRC, 'schools/sync/school-sync.service.ts'), 'utf8');
    expect(sync).not.toMatch(/\.schoolContact\./);
    // Staged contact values leave the sync reports only through the masking helpers.
    expect(sync).toContain('maskChangeValue(r.kind, r.publishedValue)');
    expect(sync).toContain('normalized: maskNormalized(r.normalized)');
    expect(sync).toContain('raw: maskRaw(r.raw)');
  });

  it('contacts are never deleted, and what an audit entry records of a contact is masked — never its value (M1)', () => {
    // Line endings normalised: the slices below look for blank lines.
    const service = readFileSync(join(SRC, 'schools/directory/school-directory-data.service.ts'), 'utf8').replace(/\r\n/g, '\n');
    for (const f of files(SRC)) expect([rel(f), /\.schoolContact\.(delete|deleteMany)\s*\(|DELETE\s+FROM\s+"SchoolContact"/i.test(readFileSync(f, 'utf8'))]).toEqual([rel(f), false]);
    const start = service.indexOf('const contactFacts');
    const facts = service.slice(service.indexOf('=>', start), service.indexOf('\n\n', start));   // the returned object
    expect(facts).toContain('masked: maskContact(c.type, c.value)');
    expect(facts.replace('maskContact(c.type, c.value)', '')).not.toMatch(/\bvalue\b\s*:|c\.value|rawValue/);
    // Every contact handed to an audit entry goes through contactFacts.
    const auditCalls = service.split('this.audit.log(').slice(1).map((c) => c.slice(0, c.indexOf('}, tx);')));
    for (const call of auditCalls) expect(call).not.toMatch(/\.value\b|rawValue/);
    // The reason of a contact change is recorded only through contactReason (e-mails and phones masked).
    const contactCalls = auditCalls.filter((c) => /'UPDATE_SCHOOL_CONTACTS'|'SCHOOL_CONTACT_VERIFIED'/.test(c));
    expect(contactCalls).toHaveLength(2);
    for (const call of contactCalls) {
      expect(call).toContain('...contactReason(dto.reason)');
      expect(call).not.toMatch(/reason:\s*dto\.reason/);
    }
  });

  it('every file that writes a school or its directory data takes the directory lock', () => {
    const writers = files(SRC).filter((f) => WRITES_SCHOOL_DATA.test(readFileSync(f, 'utf8')));
    expect(writers.map(rel).sort()).toEqual([
      'schools/admin-schools.service.ts',
      'schools/directory/school-directory-data.service.ts',
      'schools/import/school-import.service.ts',
      // Owner 2026-11-23: a codeless school's code given at registration (takes the lock shared, like every school write).
      'schools/school-code-at-registration.ts',
      'schools/sync/review/school-sync-apply.service.ts',
    ]);
    // Ordinary school writes take it shared; the sync apply (S2b) takes it exclusive.
    for (const f of writers) {
      const mode = rel(f) === 'schools/sync/review/school-sync-apply.service.ts' ? 'exclusive' : 'shared';
      expect([rel(f), new RegExp(`lockSchoolDirectory\\(tx, '${mode}'\\)`).test(readFileSync(f, 'utf8'))]).toEqual([rel(f), true]);
    }
  });

  it('the patterns catch what they must', () => {
    for (const s of ['tx.schoolContact.findMany(', 'select: { contacts: true }', 'contacts: { where', 'FROM "SchoolContact"']) expect([s, READS_CONTACTS.test(s)]).toEqual([s, true]);
    for (const s of ['tx.school.update(', 'tx.schoolProgramme.deleteMany(', 'UPDATE "School" SET', 'DELETE FROM "SchoolContact"']) expect([s, WRITES_SCHOOL_DATA.test(s)]).toEqual([s, true]);
    for (const s of ['tx.school.findMany(', 'tx.schoolAffiliation.update(', 'UPDATE "User" SET']) expect([s, WRITES_SCHOOL_DATA.test(s)]).toEqual([s, false]);
  });
});
