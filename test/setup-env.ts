/**
 * Environment for e2e tests. Runs before any application module is imported.
 *
 * TEST_DATABASE_URL must point to a disposable database: every test file
 * truncates all tables. The suite refuses to run without it so the
 * development database (DATABASE_URL) is never wiped by accident.
 */
import 'dotenv/config';
import { join } from 'path';
import { tmpdir } from 'os';

if (!process.env.TEST_DATABASE_URL) {
  throw new Error(
    'TEST_DATABASE_URL is not set. Point it at a disposable PostgreSQL database ' +
    '(e.g. `npx prisma dev --name rof-test`) — the e2e suite truncates every table.',
  );
}
if (process.env.TEST_DATABASE_URL === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must differ from DATABASE_URL.');
}

process.env.NODE_ENV        = 'test';
process.env.DATABASE_URL    = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET      = 'e2e-test-secret-that-is-long-enough-123456';
process.env.STORAGE_DRIVER  = 'local';
process.env.UPLOAD_DIR      = join(tmpdir(), `rof-e2e-${process.pid}`);
process.env.WORKERS_ENABLED = 'false';   // tests drive workers explicitly
// Marks without approval (owner 2026-11-30) is on in production; the older suites test the approval step itself, so it is
// off here and test/auto-approve-marks.e2e-spec.ts switches it on.
process.env.MARKS_AUTO_APPROVE = 'false';
process.env.THROTTLE_DISABLED = 'true';
// CSV exports read 2 rows per batch, so every CSV test crosses batch borders (keyset / offset paging).
process.env.REPORT_CSV_BATCH_SIZE = '2';
process.env.APP_URL         = 'http://localhost:5173';
// E-mail never leaves the machine in tests: dry run, no redirect, no real
// sender. Set to empty rather than deleted — the app's ConfigModule fills
// variables that are MISSING from process.env with the values in .env (which
// may hold a real Resend key); an empty value counts as "not set".
for (const key of ['RESEND_API_KEY', 'RESEND_BASE_URL', 'EMAIL_REDIRECT_TO', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) process.env[key] = '';

// Decimal marks (owner 2026-11-29): marks columns are numeric(7,2), read by Prisma as Decimal objects. In deep equality
// (toEqual, toMatchObject) a Decimal equals the number with the same value, so a test compares database marks with
// plain numbers (7.25, 16) exactly as the API returns them. Object.is checks (toBe) still need Number(...).
expect.addEqualityTesters([
  function decimalEqualsNumber(a: unknown, b: unknown) {
    const isDec = (x: unknown) => !!x && typeof x === 'object' && typeof (x as { toNumber?: unknown }).toNumber === 'function'
      && typeof (x as { toFixed?: unknown }).toFixed === 'function' && 'd' in x && 'e' in x && 's' in x;
    if (isDec(a) && typeof b === 'number') return (a as { toNumber(): number }).toNumber() === b;
    if (isDec(b) && typeof a === 'number') return (b as { toNumber(): number }).toNumber() === a;
    if (isDec(a) && isDec(b)) return (a as { equals(x: unknown): boolean }).equals(b);
    return undefined;
  },
]);
