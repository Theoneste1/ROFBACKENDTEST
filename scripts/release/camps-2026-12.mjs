#!/usr/bin/env node
/**
 * Release checks for the December Camp release (owner 2026-12-11): the four migrations
 *   20270129000000_newsletters → 20270130000000_camps → 20270131000000_camp_notices → 20270201000000_camp_notice_delivery
 * Runbook: docs/releases/camps-2026-12.md. precheck, snapshot and postcheck are READ ONLY (a READ ONLY transaction);
 * only `apply` writes. Prints counts, table names and checksums only — never connection strings or record contents.
 *
 *   RELEASE_DATABASE_URL=… node scripts/release/camps-2026-12.mjs precheck --expect-endpoint <ep-id>
 *   RELEASE_DATABASE_URL=… node scripts/release/camps-2026-12.mjs snapshot --expect-endpoint <ep-id> --out before.json
 *   RELEASE_DATABASE_URL=… node scripts/release/camps-2026-12.mjs apply --expect-endpoint <ep-id> --confirm <ep-id>   (WRITES)
 *   RELEASE_DATABASE_URL=… node scripts/release/camps-2026-12.mjs postcheck --expect-endpoint <ep-id> --before before.json
 *
 * apply: `prisma migrate deploy` does NOT run a migration in a transaction (rehearsed: a failure halfway leaves the
 * first statements applied and a failed history row that blocks every later deploy). apply runs each of the four
 * migration files, in order, in ONE transaction of its own (a failure leaves nothing of that file), then records it
 * with `prisma migrate resolve --applied` (Prisma's own history row and checksum). A file already recorded is skipped;
 * it stops at the first failure. Use the DIRECT endpoint (not "-pooler") for apply.
 *
 * Target guard (fails closed): the database host must contain the endpoint id given with --expect-endpoint (the
 * rehearsal copy's endpoint, or production's when the owner approves the release). Local databases (localhost,
 * 127.0.0.1) are accepted only with --expect-endpoint local.
 *
 * snapshot: every table's row count and checksum (md5 of every row as JSON, in a stable order; the column
 * "attachmentSource" that the release adds to EmailDelivery is left out, so an unchanged row has the same checksum
 * before and after) and the per-subject camp details (CampInvitationCamp) the release turns into camps.
 * postcheck --before: the release's four migrations are finished; every table of the snapshot except
 * CampInvitationCamp still exists with the SAME count and checksum; the camp details became exactly one Camp each
 * (same values, nothing duplicated); every new table is empty; EmailDelivery.attachmentSource is empty.
 *
 * Exit codes: 0 every check passed · 1 a check failed · 2 usage · 3 target guard refused.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const RELEASE = ['20270129000000_newsletters', '20270130000000_camps', '20270131000000_camp_notices', '20270201000000_camp_notice_delivery'];
const LAST_BEFORE = '20270128000000_email_custom_groups';
const NEW_TABLES = ['Newsletter', 'NewsletterImage', 'Camp', 'CampPublication', 'CampEmail', 'CampNotice', 'CampNoticeRecipient', 'CampNoticeCamp', 'CampSchoolReminder'];
const ADDED_COLUMNS = ['attachmentSource'];
const CAMP_FIELDS = ['disciplineId', 'year', 'campName', 'campDates', 'venue', 'reportingDate', 'reportingTime', 'confirmationDeadline', 'referencePrefix'];

const args = process.argv.slice(2);
const command = args[0];
const opt = (name) => { const i = args.indexOf(`--${name}`); return i > 0 ? args[i + 1] : undefined; };

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

/** The target guard: the host must be the expected endpoint (pooled or direct), or local with --expect-endpoint local. */
export function guardProblem(url, expected) {
  const host = hostOf(url ?? '');
  if (!host) return 'RELEASE_DATABASE_URL is missing or not a URL.';
  if (!expected) return 'Give --expect-endpoint <ep-id> (or "local" for a database on this computer).';
  const local = host === 'localhost' || host === '127.0.0.1';
  if (expected === 'local') return local ? null : 'The database is not local.';
  if (local) return 'The database is local, not the expected endpoint.';
  return host.replace('-pooler', '').startsWith(`${expected.toLowerCase()}.`) ? null : `The database endpoint is not ${expected}.`;
}

async function readOnly(url, fn) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
}

const tables = async (c) => (await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`)).rows.map((r) => r.tablename);
const quote = (t) => `"${t.replace(/"/g, '""')}"`;

async function migrations(c) {
  return (await c.query(`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name`)).rows;
}

async function snapshot(c) {
  const out = { takenAt: new Date().toISOString(), tables: {}, campDetails: null };
  const drop = ADDED_COLUMNS.map((x) => ` - '${x}'`).join('');
  for (const t of await tables(c)) {
    const r = await c.query(`SELECT count(*)::int AS n, coalesce(md5(string_agg(j, '' ORDER BY j)), '') AS sum FROM (SELECT (to_jsonb(x)${drop})::text AS j FROM ${quote(t)} x) s`);
    out.tables[t] = { count: r.rows[0].n, checksum: r.rows[0].sum };
  }
  if (out.tables.CampInvitationCamp) {
    out.campDetails = (await c.query(`SELECT ${CAMP_FIELDS.map(quote).join(', ')} FROM "CampInvitationCamp" ORDER BY "disciplineId"`)).rows
      .map((r) => ({ ...r, confirmationDeadline: new Date(r.confirmationDeadline).toISOString() }));
  }
  return out;
}

async function precheck(c) {
  const problems = [];
  const rows = await migrations(c);
  const failed = rows.filter((r) => !r.finished_at && !r.rolled_back_at).map((r) => r.migration_name);
  if (failed.length) problems.push(`unfinished or failed migrations: ${failed.join(', ')}`);
  const applied = rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name).sort();
  if (applied[applied.length - 1] !== LAST_BEFORE) problems.push(`the last applied migration is ${applied[applied.length - 1]}, expected ${LAST_BEFORE}`);
  const already = RELEASE.filter((m) => applied.includes(m));
  if (already.length) problems.push(`already applied: ${already.join(', ')}`);
  const t = new Set(await tables(c));
  if (!t.has('CampInvitationCamp')) problems.push('CampInvitationCamp is missing (the camps migration copies it)');
  for (const n of NEW_TABLES) if (t.has(n)) problems.push(`${n} already exists`);
  const invitations = Number((await c.query('SELECT count(*) FROM "CampInvitation"')).rows[0].count);
  if (invitations !== 0) problems.push(`CampInvitation has ${invitations} rows: the camps migration refuses to run (export and decide first)`);
  const details = t.has('CampInvitationCamp') ? Number((await c.query('SELECT count(*) FROM "CampInvitationCamp"')).rows[0].count) : 0;
  console.log(`applied migrations: ${applied.length} (last ${applied[applied.length - 1]}); CampInvitation rows: ${invitations}; camp details to convert: ${details}`);
  return problems;
}

export function compare(before, after, migrationsAfter, campsAfter, attachmentSourceSet) {
  const problems = [];
  const applied = migrationsAfter.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name);
  for (const m of RELEASE) if (!applied.includes(m)) problems.push(`not applied: ${m}`);
  const failed = migrationsAfter.filter((r) => !r.finished_at && !r.rolled_back_at).map((r) => r.migration_name);
  if (failed.length) problems.push(`unfinished or failed migrations: ${failed.join(', ')}`);
  for (const [t, b] of Object.entries(before.tables)) {
    if (t === 'CampInvitationCamp') {
      if (after.tables[t]) problems.push('CampInvitationCamp still exists');
      continue;
    }
    const a = after.tables[t];
    if (!a) { problems.push(`table missing after the release: ${t}`); continue; }
    if (a.count !== b.count) problems.push(`${t}: ${b.count} rows before, ${a.count} after`);
    else if (a.checksum !== b.checksum) problems.push(`${t}: same count but different content`);
  }
  for (const t of NEW_TABLES) {
    if (!after.tables[t]) problems.push(`new table missing: ${t}`);
    else if (t !== 'Camp' && after.tables[t].count !== 0) problems.push(`${t} should be empty, has ${after.tables[t].count} rows`);
  }
  const details = before.campDetails ?? [];
  const key = (r) => JSON.stringify(CAMP_FIELDS.map((f) => (f === 'confirmationDeadline' ? new Date(r[f]).toISOString() : r[f])));
  const want = details.map(key).sort();
  const got = campsAfter.map(key).sort();
  if (JSON.stringify(want) !== JSON.stringify(got)) problems.push(`camps: expected exactly the ${want.length} former camp details, found ${got.length} camps that do not match one to one`);
  if (new Set(got).size !== got.length) problems.push('duplicate camps');
  if (attachmentSourceSet > 0) problems.push(`EmailDelivery.attachmentSource set on ${attachmentSourceSet} existing rows`);
  return problems;
}

/** Each migration in a transaction of its own, then Prisma's history row; stops at the first failure. */
async function apply(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const m of RELEASE) {
      const done = (await client.query(`SELECT 1 FROM "_prisma_migrations" WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`, [m])).rowCount;
      if (done) { console.log(`skip ${m} (already applied)`); continue; }
      const sql = readFileSync(join(ROOT, 'prisma', 'migrations', m, 'migration.sql'), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        return [`${m} failed and was rolled back entirely (nothing of it remains): ${e.message}`];
      }
      execFileSync(process.execPath, [join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'resolve', '--applied', m],
        { cwd: ROOT, env: { ...process.env, DATABASE_URL: url }, stdio: ['ignore', 'ignore', 'inherit'] });
      console.log(`applied ${m}`);
    }
    return [];
  } finally {
    await client.end();
  }
}

async function main() {
  if (!['precheck', 'snapshot', 'postcheck', 'apply'].includes(command)) {
    console.error('usage: camps-2026-12.mjs precheck|snapshot|apply|postcheck --expect-endpoint <ep-id|local> [--confirm <ep-id|local>] [--out f] [--before f]');
    process.exit(2);
  }
  const url = process.env.RELEASE_DATABASE_URL;
  const refused = guardProblem(url, opt('expect-endpoint'));
  if (refused) { console.error(`REFUSED: ${refused}`); process.exit(3); }
  console.log(`target: ${hostOf(url).replace(/^([^.]+).*/, '$1')} (${command === 'apply' ? 'WRITES' : 'read only'})`);
  let problems = [];
  if (command === 'precheck') problems = await readOnly(url, precheck);
  if (command === 'apply') {
    if (opt('confirm') !== opt('expect-endpoint')) { console.error('REFUSED: apply WRITES — repeat the endpoint with --confirm <ep-id>.'); process.exit(3); }
    problems = await apply(url);
  }
  if (command === 'snapshot') {
    const out = opt('out');
    if (!out) { console.error('Give --out <file>.'); process.exit(2); }
    const snap = await readOnly(url, snapshot);
    writeFileSync(out, JSON.stringify(snap, null, 2));
    console.log(`snapshot of ${Object.keys(snap.tables).length} tables written to ${out}`);
  }
  if (command === 'postcheck') {
    const file = opt('before');
    if (!file) { console.error('Give --before <snapshot file>.'); process.exit(2); }
    const before = JSON.parse(readFileSync(file, 'utf8'));
    problems = await readOnly(url, async (c) => {
      const after = await snapshot(c);
      const camps = (await c.query(`SELECT ${CAMP_FIELDS.map(quote).join(', ')} FROM "Camp"`)).rows;
      const set = Number((await c.query('SELECT count(*) FROM "EmailDelivery" WHERE "attachmentSource" IS NOT NULL')).rows[0].count);
      console.log(`tables before ${Object.keys(before.tables).length}, after ${Object.keys(after.tables).length}; camps ${camps.length}`);
      return compare(before, after, await migrations(c), camps, set);
    });
  }
  if (problems.length) {
    for (const p of problems) console.error(`FAIL ${p}`);
    process.exit(1);
  }
  console.log(`${command}: every check passed`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  main().catch((e) => { console.error(`ERROR ${e.message}`); process.exit(1); });
}
