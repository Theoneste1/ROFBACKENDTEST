/**
 * Google Contacts sync (owner 2026-12-14), PR 1, end to end — with the in-memory Google (src/google-contacts/testing):
 *  - Super Administrators only (googleContacts.manage); an Administrator gets 403, a visitor 401.
 *  - Connect: the consent page (PKCE, the one account, the contacts scope); Google's return stores the refresh token
 *    ENCRYPTED; any other account, a missing scope, a refusal, a replayed or unknown state: refused, nothing kept.
 *  - Dry run: each school's latest registration × the owner's contacts → create / rename / nothing / review / skip,
 *    with the report; nothing is written to Google; one run at a time; a revoked authorisation → reconnect.
 *  - Disconnect: revoked at Google, deleted here. No token ever appears in an answer or the audit log.
 */
import { randomBytes, randomUUID } from 'crypto';

import { GoogleContactsClient } from '../src/google-contacts/google-contacts.client.js';
import { GoogleContactsService } from '../src/google-contacts/google-contacts.service.js';
import { FakePeople } from '../src/google-contacts/testing/fake-people.js';
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

describe('Google Contacts sync (e2e)', () => {
  let ctx: TestContext;
  let fake: FakePeople;
  let sa: string, admin: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const A = '/api/v1/admin/google-contacts';
  const CB = '/api/v1/google-contacts/oauth/callback';
  const REDIRECT = 'https://api.rof.test/api/v1/google-contacts/oauth/callback';
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };
  const service = () => ctx.app.get(GoogleContactsService);

  /** Start a connection and play Google's consent page: the address Google sends the browser back to. */
  async function consent(opts: { deny?: boolean } = {}) {
    const url = new URL((await http().post(`${A}/connect`).set(bearer(sa)).expect(200)).body.url);
    const state = url.searchParams.get('state')!;
    if (opts.deny) return { state, res: await http().get(CB).query({ state, error: 'access_denied' }).expect(302) };
    const c = fake.consent(url.searchParams.get('code_challenge')!, url.searchParams.get('redirect_uri')!);
    return { state, url, code: c, res: await http().get(CB).query({ code: c, state, scope: 'email openid', authuser: '0', prompt: 'consent' }).expect(302) };
  }

  beforeAll(async () => {
    Object.assign(process.env, {
      GOOGLE_CONTACTS_ENABLED: 'true', GOOGLE_CONTACTS_CLIENT_ID: 'client-id.apps.googleusercontent.com', GOOGLE_CONTACTS_CLIENT_SECRET: 'client-secret-value',
      GOOGLE_CONTACTS_REDIRECT_URI: REDIRECT, GOOGLE_CONTACTS_ACCOUNT: 'owner@rof.test', GOOGLE_CONTACTS_TOKEN_KEY: randomBytes(32).toString('base64'),
      APP_URL: 'https://lms.rof.test',
    });
    ctx = await createTestApp();
    fake = new FakePeople();
    ctx.app.get(GoogleContactsClient).useForTests(fake);
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    await p().user.create({ data: { username: 'gc.sa', firstName: 'Theo', lastName: 'Owner', email: 'gc.sa@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    [sa, admin] = await Promise.all([login(ctx, 'gc.sa'), login(ctx, 'admin')]);
  }, 180_000);
  afterAll(async () => {
    await ctx?.app.close();
    for (const k of ['GOOGLE_CONTACTS_ENABLED', 'GOOGLE_CONTACTS_CLIENT_ID', 'GOOGLE_CONTACTS_CLIENT_SECRET', 'GOOGLE_CONTACTS_REDIRECT_URI', 'GOOGLE_CONTACTS_ACCOUNT', 'GOOGLE_CONTACTS_TOKEN_KEY']) delete process.env[k];
  });

  it('Super Administrators only; before connecting: configured, not connected', async () => {
    expect((await http().get(A)).status).toBe(401);
    expect(await code(http().get(A).set(bearer(admin)))).toEqual([403, 'PERMISSION_REQUIRED']);
    expect(await code(http().post(`${A}/connect`).set(bearer(admin)))).toEqual([403, 'PERMISSION_REQUIRED']);
    const s = (await http().get(A).set(bearer(sa)).expect(200)).body;
    expect(s).toMatchObject({ configured: true, missingSettings: [], expectedAccount: 'owner@rof.test', connection: { status: 'NOT_CONNECTED', account: null }, latestDryRun: null });
    expect(await code(http().post(`${A}/dry-runs`).set(bearer(sa)))).toEqual([409, 'GOOGLE_CONTACTS_NOT_CONNECTED']);
  });

  it('connect: the consent page asks for the one account and the contacts only (PKCE); the return stores the token encrypted', async () => {
    const { url, res } = await consent();
    expect(url!.origin + url!.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url!.searchParams)).toMatchObject({
      client_id: 'client-id.apps.googleusercontent.com', redirect_uri: REDIRECT, response_type: 'code', access_type: 'offline', prompt: 'consent',
      scope: 'openid email https://www.googleapis.com/auth/contacts', code_challenge_method: 'S256', login_hint: 'owner@rof.test', hd: 'rof.test',
    });
    expect(url!.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Back to the LMS page (the site address is the server's APP_URL), saying only "connected" — never a token.
    expect(res.headers.location).toMatch(/^https?:\/\/[^/]+\/admin\/google-contacts\?connected=1$/);
    const s = (await http().get(A).set(bearer(sa)).expect(200)).body;
    expect(s.connection).toMatchObject({ status: 'CONNECTED', account: 'owner@rof.test', connectedBy: 'Theo Owner' });
    const row = await p().googleContactsConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(row.refreshTokenEncrypted).toMatch(/^v1\./);
    expect(row.refreshTokenEncrypted).not.toContain('rt-');
    expect(row.pendingStateHash).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(/rt-|at-|client-secret/);
    expect(JSON.stringify(await p().auditLog.findMany({ where: { action: { startsWith: 'GOOGLE_CONTACTS_' } } }))).not.toMatch(/rt-|at-|client-secret/);
  });

  it('refused: a replayed or unknown state, a refusal on Google\'s page, another account, a missing scope, a Google failure', async () => {
    // A state is used once.
    const first = await consent();
    expect((await http().get(CB).query({ code: 'x', state: first.state }).expect(302)).headers.location).toMatch(/error=STATE_INVALID$/);
    expect((await http().get(CB).query({ code: 'x', state: 'made-up' }).expect(302)).headers.location).toMatch(/error=STATE_INVALID$/);
    expect((await http().get(CB).expect(302)).headers.location).toMatch(/error=STATE_INVALID$/);
    // The user refused on Google's page.
    expect((await consent({ deny: true })).res.headers.location).toMatch(/error=DENIED$/);
    // Another account: refused, and its authorisation revoked at once.
    fake.account_ = { sub: 'other', email: 'someone.else@rof.test', emailVerified: true, hd: 'rof.test' };
    fake.calls.length = 0;
    expect((await consent()).res.headers.location).toMatch(/error=WRONG_ACCOUNT$/);
    expect(fake.calls).toContain('revoke');
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.connection).toMatchObject({ status: 'CONNECTED', account: 'owner@rof.test', lastError: expect.stringContaining('someone.else@rof.test') });
    fake.account_ = { sub: 'google-sub-1', email: 'owner@rof.test', emailVerified: true, hd: 'rof.test' };
    // The contacts box not ticked.
    fake.grantedScopes = 'openid email';
    expect((await consent()).res.headers.location).toMatch(/error=SCOPE_MISSING$/);
    fake.grantedScopes = 'openid email https://www.googleapis.com/auth/contacts';
    // Google unavailable.
    fake.failures.exchangeCode = 1;
    expect((await consent()).res.headers.location).toMatch(/error=GOOGLE_ERROR$/);
    expect(await p().auditLog.count({ where: { action: 'GOOGLE_CONTACTS_CONNECT_REFUSED' } })).toBe(4);
    // Still connected with the first authorisation.
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.connection.status).toBe('CONNECTED');
  });

  let runId = '';
  it('dry run: the latest registration of each school × the owner\'s contacts; nothing written to Google', async () => {
    const edition = await p().competitionEdition.create({ data: { year: 2095, name: 'ROC 2095', status: 'CLOSED', registrationOpensAt: new Date('2095-01-01'), registrationClosesAt: new Date('2095-12-01') } });
    let seq = 0;
    const regRow = (school: string, status: 'SUBMITTED' | 'REJECTED', ht: [string, string, string], contact: [string, string, string, string], coord: [string, string, string]) => ({
      editionId: edition.id, reference: `ROC95-${String(++seq).padStart(6, '0')}`, sequence: seq, schoolKey: `name:${school.toLowerCase()}`, schoolName: school,
      schoolProvince: 'Kigali', schoolDistrict: 'Gasabo', schoolSector: 'Remera', schoolType: 'PUBLIC' as const,
      contactFirstName: contact[0], contactLastName: contact[1], contactEmail: 'c@x.test', contactPhone: contact[2], contactRole: contact[3] as never,
      headTeacherFirstName: ht[0], headTeacherLastName: ht[1], headTeacherEmail: 'h@x.test', headTeacherPhone: ht[2],
      coordinatorFirstName: coord[0], coordinatorLastName: coord[1], coordinatorEmail: 'k@x.test', coordinatorPhone: coord[2], coordinatorTestDeliveryEmail: 'k@x.test',
      primaryP5P6: 0, juniorS1S3: 5, seniorS4S5: 0, totalStudents: 5, idempotencyKey: randomUUID(), requestHash: 'x', response: {}, status,
    });
    await p().competitionRegistration.createMany({ data: [
      // The owner's screenshot: contact person = coordinating teacher.
      regRow('GS Kigali', 'SUBMITTED', ['Catherine', 'KAZIBERA', '+250787149603'], ['Jean de Dieu', 'MUNEZERO', '+250788111222', 'TEACHER'], ['Jean de Dieu', 'MUNEZERO', '+250788111222']),
      // A director of studies (T); a coordinator giving the director's number with another name (review).
      regRow('Lycee de Kigali', 'SUBMITTED', ['Emmanuel', 'HABIMANA', '+250788000010'], ['Patrick', 'NIYONZIMA', '+250788000011', 'DIRECTOR_OF_STUDIES'], ['Alice', 'UWASE', '+250788000011']),
      // Rejected: never synchronised.
      regRow('GS Rejected', 'REJECTED', ['Paul', 'KAGABO', '+250788000020'], ['Paul', 'KAGABO', '+250788000020', 'HEAD_TEACHER'], ['Ann', 'MUKAMANA', '+250788000021']),
    ] });
    // The owner's contacts: Catherine saved without the school; a "Mama" on Patrick's number; Emmanuel already by the convention.
    fake.addContact('Catherine KAZIBERA', [{ value: '0787 149 603', canonicalForm: '+250787149603' }]);
    fake.addContact('Mama', [{ value: '0788000011' }]);
    fake.addContact('Lycee de Kigali HT Emmanuel HABIMANA', [{ value: '+250 788 000 010' }]);
    fake.addContact('Plumber', [{ value: '+250788999999' }]);
    fake.calls.length = 0;

    const run = (await http().post(`${A}/dry-runs`).set(bearer(sa)).expect(201)).body;
    runId = run.id;
    expect(run).toMatchObject({ kind: 'DRY_RUN', status: 'RUNNING' });
    await service().idle();
    const done = (await http().get(`${A}/runs/${runId}`).set(bearer(sa)).expect(200)).body;
    expect(done).toMatchObject({ status: 'SUCCEEDED', googleAccountEmail: 'owner@rof.test', startedBy: 'Theo Owner', counts: {
      schools: 2, headTeachers: 2, teachers: 3, create: 1, rename: 1, alreadyCorrect: 1, review: 2, skipped: 0, duplicatesAvoided: 1, googleContactsRead: 4, schoolsWithChanges: 1,
    } });
    // Reading only: the contact list (in pages of 2) and the token refresh — never a change.
    expect([...new Set(fake.calls)].sort()).toEqual(['listContacts']);
    const all = (await http().get(`${A}/runs/${runId}/proposals`).set(bearer(sa)).expect(200)).body;
    expect(all.meta.total).toBe(5);
    expect(all.data.map((x: any) => [x.targetName, x.action, x.reason])).toEqual([
      ['GS Kigali HT Catherine KAZIBERA', 'RENAME', 'NAME_MATCHES'],
      ['GS Kigali T Jean de Dieu MUNEZERO', 'CREATE', 'NEW_NUMBER'],
      ['Lycee de Kigali HT Emmanuel HABIMANA', 'NONE', 'ALREADY_CORRECT'],
      ['Lycee de Kigali T Alice UWASE', 'REVIEW', 'SAME_PHONE_DIFFERENT_NAMES'],
      ['Lycee de Kigali T Patrick NIYONZIMA', 'REVIEW', 'DIFFERENT_NAME'],
    ]);
    expect(all.data[0]).toMatchObject({ googleCurrentName: 'Catherine KAZIBERA', phone: '+250787149603', sources: ['HEAD_TEACHER'] });
    expect(all.data[1].sources).toEqual(['CONTACT', 'COORDINATOR']);
    expect((await http().get(`${A}/runs/${runId}/proposals`).query({ action: 'REVIEW', search: 'patrick' }).set(bearer(sa)).expect(200)).body.data.map((x: any) => x.fullName)).toEqual(['Patrick NIYONZIMA']);
    const csv = await http().get(`${A}/runs/${runId}/proposals.csv`).set(bearer(sa)).buffer(true).parse((r, cb) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => cb(null, d)); }).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['cache-control']).toBe('private, no-store');
    expect(csv.body).toContain('School,Role,Name,Phone');
    expect(csv.body).toContain('GS Kigali HT Catherine KAZIBERA');
    expect(csv.body).not.toContain('GS Rejected');
    expect((await http().get(`${A}/runs`).set(bearer(sa)).expect(200)).body.data[0]).toMatchObject({ id: runId, status: 'SUCCEEDED' });
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.latestDryRun).toMatchObject({ id: runId });
    expect(await code(http().get(`${A}/runs/${randomUUID()}`).set(bearer(sa)))).toEqual([404, 'NOT_FOUND']);
    expect(await code(http().get(`${A}/runs/${runId}/proposals`).set(bearer(admin)))).toEqual([403, 'PERMISSION_REQUIRED']);
  });

  it('LMS teachers (owner 2026-12-25): every active Teacher account with a number, as "<School> T <Full name>"; archived or without a school left out', async () => {
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash!;
    const nyamata = await p().school.create({ data: { name: 'EP Nyamata', location: 'Bugesera' } });
    const teacher = (u: string, first: string, last: string, phone: string | null, status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') => p().user.create({ data: {
      username: u, firstName: first, lastName: last, email: `${u}@test.local`, role: 'TEACHER', passwordHash: hash, activatedAt: new Date(), phone, accountStatus: status,
    } });
    const eric = await teacher('gc.t1', 'Eric', 'MUGISHA', '+250788555666');
    const gone = await teacher('gc.t2', 'Old', 'TEACHER', '+250788555667', 'ARCHIVED');
    const nophone = await teacher('gc.t3', 'No', 'PHONE', null);
    await teacher('gc.t4', 'No', 'SCHOOL', '+250788555668');
    await p().teacherSchoolAssignment.createMany({ data: [eric, gone, nophone].map((t, i) => ({ teacherId: t.id, schoolId: nyamata.id, role: i === 0 ? 'PRIMARY' as const : 'SECONDARY' as const })) });

    const run = (await http().post(`${A}/dry-runs`).set(bearer(sa)).expect(201)).body;
    await service().idle();
    const done = (await http().get(`${A}/runs/${run.id}`).set(bearer(sa)).expect(200)).body;
    expect(done.counts).toMatchObject({ lmsTeachers: 1 });
    const found = (await http().get(`${A}/runs/${run.id}/proposals`).query({ search: 'Nyamata' }).set(bearer(sa)).expect(200)).body.data;
    expect(found.map((x: any) => [x.targetName, x.action, x.sources, x.registrationId])).toEqual([['EP Nyamata T Eric MUGISHA', 'CREATE', ['LMS_TEACHER'], null]]);
    const all = (await http().get(`${A}/runs/${run.id}/proposals`).query({ limit: 200 }).set(bearer(sa)).expect(200)).body.data.map((x: any) => x.fullName);
    for (const n of ['Old TEACHER', 'No PHONE', 'No SCHOOL']) expect(all).not.toContain(n);
    runId = run.id;
  });

  it('one run at a time; a run left running by a restart is closed', async () => {
    const stuck = await p().googleContactsRun.create({ data: { kind: 'DRY_RUN', googleAccountEmail: 'owner@rof.test' } });
    expect(await code(http().post(`${A}/dry-runs`).set(bearer(sa)))).toEqual([409, 'RUN_IN_PROGRESS']);
    await p().googleContactsRun.update({ where: { id: stuck.id }, data: { startedAt: new Date(Date.now() - 3_600_000) } });
    await http().post(`${A}/dry-runs`).set(bearer(sa)).expect(201);
    await service().idle();
    expect(await p().googleContactsRun.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: 'FAILED', error: expect.stringContaining('Interrupted') });
  });

  it('a save interrupted by a restart (owner 2026-12-25): the page no longer shows "Running…"; a running save is never cut short', async () => {
    const fresh = await p().googleContactsRun.create({ data: { kind: 'APPLY', googleAccountEmail: 'owner@rof.test' } });
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.running).toMatchObject({ id: fresh.id });   // started by this server: running
    await p().googleContactsRun.update({ where: { id: fresh.id }, data: { startedAt: new Date(Date.now() - 13 * 3_600_000) } });
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.running).toBeNull();
    expect(await p().googleContactsRun.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ status: 'FAILED', error: expect.stringContaining('What was already saved stays saved') });
    await http().post(`${A}/dry-runs`).set(bearer(sa)).expect(201);
    await service().idle();
  });

  it('Google withdraws the authorisation: the run fails, the connection asks to reconnect; connecting again works', async () => {
    fake.revokeAll();
    await http().post(`${A}/dry-runs`).set(bearer(sa)).expect(201);
    await service().idle();
    const s = (await http().get(A).set(bearer(sa)).expect(200)).body;
    expect(s.connection).toMatchObject({ status: 'NEEDS_RECONNECT', lastError: expect.stringContaining('Connect the account again') });
    expect((await http().get(`${A}/runs`).set(bearer(sa)).expect(200)).body.data[0]).toMatchObject({ status: 'FAILED' });
    expect(await code(http().post(`${A}/dry-runs`).set(bearer(sa)))).toEqual([409, 'GOOGLE_RECONNECT_NEEDED']);
    expect((await consent()).res.headers.location).toMatch(/connected=1$/);
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.connection.status).toBe('CONNECTED');
  });

  it('disconnect: revoked at Google, deleted here', async () => {
    fake.calls.length = 0;
    expect((await http().post(`${A}/disconnect`).set(bearer(sa)).expect(200)).body.connection).toMatchObject({ status: 'NOT_CONNECTED', account: null });
    expect(fake.calls).toContain('revoke');
    expect(await p().googleContactsConnection.findUniqueOrThrow({ where: { id: 'default' } })).toMatchObject({ refreshTokenEncrypted: null, googleAccountEmail: null });
    expect(await code(http().post(`${A}/dry-runs`).set(bearer(sa)))).toEqual([409, 'GOOGLE_CONTACTS_NOT_CONNECTED']);
    expect(await code(http().post(`${A}/disconnect`).set(bearer(admin)))).toEqual([403, 'PERMISSION_REQUIRED']);
  });
});
