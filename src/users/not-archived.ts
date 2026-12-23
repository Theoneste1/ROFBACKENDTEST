/**
 * Owner 2026-12-23: "when I archive the user, it should not appear anywhere, unless I go to check in the archived users."
 *
 * An archived account (User.accountStatus = ARCHIVED) is left out of every list, count and page that shows people:
 * public pages, staff lists, groups, results, reports, dashboards, sheets. It is still found
 *   - on the Users page with the Archived filter (the archived users view), and
 *   - in history that must stay whole: the audit log, activity history, e-mail delivery logs, "changed by" names.
 * Ranks are NOT worked out again (owner 2026-12-23: "no ranking"): an archived student's row is hidden, and every other
 * student keeps their rank.
 *
 * Use NOT_ARCHIVED on a User (`student: NOT_ARCHIVED`, `user: NOT_ARCHIVED`, `{ AND: [where, NOT_ARCHIVED] }`), and
 * notArchivedSql(alias) in raw SQL.
 */
import { Prisma } from '../generated/prisma/client.js';

export const NOT_ARCHIVED = { accountStatus: { not: 'ARCHIVED' } } as const satisfies Prisma.UserWhereInput;

/** Raw SQL (Prisma.sql): `AND ${notArchivedSql('u')}` → `u."accountStatus" <> 'ARCHIVED'`. The alias is a fixed identifier in our code. */
export function notArchivedSql(alias: string): Prisma.Sql {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  return Prisma.raw(`${alias}."accountStatus" <> 'ARCHIVED'`);
}
