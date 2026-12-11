// Tests for scripts/release/camps-2026-12.mjs — run: node --test scripts/release/camps-2026-12.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, guardProblem } from './camps-2026-12.mjs';

test('the target guard: only the expected endpoint (pooled or direct), local only when asked', () => {
  const prod = 'postgresql://u:p@ep-small-pine-bdfagmts-pooler.c-2.eu-central-1.aws.neon.tech/neondb';
  const copy = 'postgresql://u:p@ep-quiet-copy-123456.c-2.eu-central-1.aws.neon.tech/neondb';
  assert.equal(guardProblem(copy, 'ep-quiet-copy-123456'), null);
  assert.equal(guardProblem(prod, 'ep-small-pine-bdfagmts'), null);
  assert.match(guardProblem(prod, 'ep-quiet-copy-123456'), /not ep-quiet-copy/);
  assert.match(guardProblem(copy, undefined), /expect-endpoint/);
  assert.match(guardProblem(undefined, 'x'), /missing/);
  assert.equal(guardProblem('postgres://u:p@localhost:5432/db', 'local'), null);
  assert.match(guardProblem('postgres://u:p@localhost:5432/db', 'ep-x'), /local/);
  assert.match(guardProblem(copy, 'local'), /not local/);
});

const migrations = (names) => names.map((migration_name) => ({ migration_name, finished_at: new Date(), rolled_back_at: null }));
const RELEASE = ['20270129000000_newsletters', '20270130000000_camps', '20270131000000_camp_notices', '20270201000000_camp_notice_delivery'];
const detail = { disciplineId: 'd1', year: 2026, campName: 'Physics December Camp 2026', campDates: '20 – 27 December', venue: 'X', reportingDate: 'Sun', reportingTime: '11:00', confirmationDeadline: '2026-12-16T00:00:00.000Z', referencePrefix: 'ROF/CAMP' };
const before = { tables: { User: { count: 10, checksum: 'a' }, EmailDelivery: { count: 3, checksum: 'b' }, CampInvitation: { count: 0, checksum: '' }, CampInvitationCamp: { count: 1, checksum: 'c' } }, campDetails: [detail] };
const after = (over = {}) => ({ tables: {
  User: { count: 10, checksum: 'a' }, EmailDelivery: { count: 3, checksum: 'b' }, CampInvitation: { count: 0, checksum: '' },
  Newsletter: { count: 0 }, NewsletterImage: { count: 0 }, Camp: { count: 1 }, CampPublication: { count: 0 }, CampEmail: { count: 0 }, CampNotice: { count: 0 }, CampNoticeRecipient: { count: 0 }, CampNoticeCamp: { count: 0 }, CampSchoolReminder: { count: 0 }, ...over,
} });

test('postcheck: a correct release passes', () => {
  assert.deepEqual(compare(before, after(), migrations(RELEASE), [{ ...detail, confirmationDeadline: new Date(detail.confirmationDeadline) }], 0), []);
});

test('postcheck: lost or changed records, a missing migration, wrong or duplicate camps, a leftover table all fail', () => {
  assert.match(compare(before, after({ User: { count: 9, checksum: 'a' } }), migrations(RELEASE), [detail], 0).join(), /User: 10 rows before, 9 after/);
  assert.match(compare(before, after({ EmailDelivery: { count: 3, checksum: 'z' } }), migrations(RELEASE), [detail], 0).join(), /EmailDelivery: same count but different content/);
  assert.match(compare(before, after(), migrations(RELEASE.slice(0, 3)), [detail], 0).join(), /not applied: 20270201000000_camp_notice_delivery/);
  assert.match(compare(before, after(), migrations(RELEASE), [detail, detail], 0).join(), /do not match one to one/);
  assert.match(compare(before, after(), migrations(RELEASE), [{ ...detail, venue: 'Y' }], 0).join(), /do not match/);
  assert.match(compare(before, after({ CampInvitationCamp: { count: 1 } }), migrations(RELEASE), [detail], 0).join(), /still exists/);
  assert.match(compare(before, after({ CampNotice: { count: 2 } }), migrations(RELEASE), [detail], 0).join(), /CampNotice should be empty/);
  assert.match(compare(before, after(), migrations(RELEASE), [detail], 4).join(), /attachmentSource set on 4/);
});
