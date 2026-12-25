/**
 * Google Contacts sync (owner 2026-12-14), PR 2, end to end — with the in-memory Google (src/google-contacts/testing):
 *  - Choices on the latest dry run: CREATE / RENAME applied unless skipped; a REVIEW waits for "create", "rename" or
 *    "skip"; a skip is remembered (later dry runs: OWNER_SKIPPED) and can be removed.
 *  - Apply: reads Google again; a contact changed since the dry run is left as it is (CHANGED); creates and renames are
 *    recorded; a dry run is applied once; only the latest dry run.
 *  - Undo: renamed contacts get their old name back, created contacts are deleted — only when nobody changed them since.
 *  - Automatic saving: only after a first apply; new numbers only; nothing when nothing changed.
 *  - Super Administrators only.
 */
import { randomBytes, randomUUID } from 'crypto';

import { GoogleContactsApplyService } from '../src/google-contacts/google-contacts-apply.service.js';
import { GoogleContactsClient } from '../src/google-contacts/google-contacts.client.js';
import { GoogleContactsService } from '../src/google-contacts/google-contacts.service.js';
import { CLIENT_DATA_KEY } from '../src/google-contacts/google-contacts.rules.js';
import { FakePeople } from '../src/google-contacts/testing/fake-people.js';
import { bearer, createTestApp, login, type TestContext } from './helpers.js';

describe('Google Contacts sync — apply, undo, automatic saving (e2e)', () => {
  let ctx: TestContext;
  let fake: FakePeople;
  let sa: string, admin: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const A = '/api/v1/admin/google-contacts';
  const CB = '/api/v1/google-contacts/oauth/callback';
  const REDIRECT = 'https://api.rof.test/api/v1/google-contacts/oauth/callback';
  const code = async (r: any) => { const res = await r; return [res.status, res.body?.code]; };
  const dry = () => ctx.app.get(GoogleContactsService);
  const applying = () => ctx.app.get(GoogleContactsApplyService);
  let editionId = '';
  let seq = 0;

  async function addRegistration(school: string, ht: [string, string, string], contact: [string, string, string, string], coord: [string, string, string]) {
    await p().competitionRegistration.create({ data: {
      editionId, reference: `ROC96-${String(++seq).padStart(6, '0')}`, sequence: seq, schoolKey: `name:${school.toLowerCase()}`, schoolName: school,
      schoolProvince: 'Kigali', schoolDistrict: 'Gasabo', schoolSector: 'Remera', schoolType: 'PUBLIC',
      contactFirstName: contact[0], contactLastName: contact[1], contactEmail: 'c@x.test', contactPhone: contact[2], contactRole: contact[3] as never,
      headTeacherFirstName: ht[0], headTeacherLastName: ht[1], headTeacherEmail: 'h@x.test', headTeacherPhone: ht[2],
      coordinatorFirstName: coord[0], coordinatorLastName: coord[1], coordinatorEmail: 'k@x.test', coordinatorPhone: coord[2], coordinatorTestDeliveryEmail: 'k@x.test',
      primaryP5P6: 0, juniorS1S3: 5, seniorS4S5: 0, totalStudents: 5, idempotencyKey: randomUUID(), requestHash: 'x', response: {}, status: 'SUBMITTED',
    } });
  }

  async function dryRun(): Promise<string> {
    const run = (await http().post(`${A}/dry-runs`).set(bearer(sa)).expect(201)).body;
    await dry().idle();
    expect((await http().get(`${A}/runs/${run.id}`).set(bearer(sa)).expect(200)).body.status).toBe('SUCCEEDED');
    return run.id;
  }
  async function proposals(runId: string) {
    return (await http().get(`${A}/runs/${runId}/proposals`).query({ limit: 200 }).set(bearer(sa)).expect(200)).body.data as any[];
  }
  const by = (rows: any[], name: string) => rows.find((r) => r.fullName === name)!;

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
    await p().user.create({ data: { username: 'gc2.sa', firstName: 'Theo', lastName: 'Owner', email: 'gc2.sa@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    [sa, admin] = await Promise.all([login(ctx, 'gc2.sa'), login(ctx, 'admin')]);
    // Connect (the consent page played by the fake Google).
    const url = new URL((await http().post(`${A}/connect`).set(bearer(sa)).expect(200)).body.url);
    const c = fake.consent(url.searchParams.get('code_challenge')!, url.searchParams.get('redirect_uri')!);
    expect((await http().get(CB).query({ code: c, state: url.searchParams.get('state')! }).expect(302)).headers.location).toMatch(/connected=1$/);

    editionId = (await p().competitionEdition.create({ data: { year: 2096, name: 'ROC 2096', status: 'CLOSED', registrationOpensAt: new Date('2096-01-01'), registrationClosesAt: new Date('2096-12-01') } })).id;
    await addRegistration('GS Kigali', ['Catherine', 'KAZIBERA', '+250787149603'], ['Jean de Dieu', 'MUNEZERO', '+250788111222', 'TEACHER'], ['Jean de Dieu', 'MUNEZERO', '+250788111222']);
    await addRegistration('Lycee de Kigali', ['Emmanuel', 'HABIMANA', '+250788000010'], ['Patrick', 'NIYONZIMA', '+250788000011', 'DIRECTOR_OF_STUDIES'], ['Alice', 'UWASE', '+250788000011']);
    fake.addContact('Catherine KAZIBERA', [{ value: '0787 149 603', canonicalForm: '+250787149603' }]);
    fake.addContact('Mama', [{ value: '0788000011' }], [{ key: 'other', value: 'kept' }]);
    fake.addContact('Lycee de Kigali HT Emmanuel HABIMANA', [{ value: '+250 788 000 010' }]);
  }, 180_000);
  afterAll(async () => {
    await ctx?.app.close();
    for (const k of ['GOOGLE_CONTACTS_ENABLED', 'GOOGLE_CONTACTS_CLIENT_ID', 'GOOGLE_CONTACTS_CLIENT_SECRET', 'GOOGLE_CONTACTS_REDIRECT_URI', 'GOOGLE_CONTACTS_ACCOUNT', 'GOOGLE_CONTACTS_TOKEN_KEY']) delete process.env[k];
  });

  let first = '';
  let applyId = '';

  it('choices: CREATE / RENAME by default, a REVIEW waits; impossible choices refused; a skip is remembered', async () => {
    first = await dryRun();
    const rows = await proposals(first);
    expect(rows.map((r) => [r.fullName, r.action, r.choice, r.canRename])).toEqual([
      ['Catherine KAZIBERA', 'RENAME', null, true],
      ['Jean de Dieu MUNEZERO', 'CREATE', null, false],
      ['Emmanuel HABIMANA', 'NONE', null, true],
      ['Alice UWASE', 'REVIEW', null, false],
      ['Patrick NIYONZIMA', 'REVIEW', null, true],
    ]);
    expect(JSON.stringify(rows)).not.toContain('people/c');
    expect((await http().get(`${A}/runs/${first}/summary`).set(bearer(sa)).expect(200)).body).toEqual({ willCreate: 1, willRename: 1, reviewWaiting: 2, skippedByYou: 0 });

    const choose = (ids: string[], choice: string | null, token = sa) => http().post(`${A}/runs/${first}/choices`).set(bearer(token)).send({ ids, choice });
    expect(await code(choose([by(rows, 'Alice UWASE').id], 'RENAME'))).toEqual([400, 'CHOICE_NOT_POSSIBLE']);
    expect(await code(choose([by(rows, 'Emmanuel HABIMANA').id], 'SKIP'))).toEqual([400, 'CHOICE_NOT_POSSIBLE']);
    expect(await code(choose([randomUUID()], 'SKIP'))).toEqual([404, 'NOT_FOUND']);
    expect(await code(choose([by(rows, 'Alice UWASE').id], 'MAYBE'))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await code(choose([by(rows, 'Alice UWASE').id], 'SKIP', admin))).toEqual([403, 'PERMISSION_REQUIRED']);

    // Patrick: rename "Mama"; Alice (same number as Patrick, another name): skipped — remembered.
    expect((await choose([by(rows, 'Patrick NIYONZIMA').id], 'RENAME').expect(200)).body).toMatchObject({ updated: 1, willCreate: 1, willRename: 2, reviewWaiting: 1 });
    expect((await choose([by(rows, 'Alice UWASE').id], 'SKIP').expect(200)).body).toMatchObject({ willRename: 2, reviewWaiting: 0, skippedByYou: 1 });
    expect(await p().googleContactsSkip.findMany({ select: { phone: true, label: true, fullName: true } })).toEqual([{ phone: '+250788000011', label: 'T', fullName: 'Alice UWASE' }]);
    // Skipping Jean and back to the default: the skip is forgotten again.
    await choose([by(rows, 'Jean de Dieu MUNEZERO').id], 'SKIP').expect(200);
    expect(await p().googleContactsSkip.count()).toBe(2);
    expect((await choose([by(rows, 'Jean de Dieu MUNEZERO').id], null).expect(200)).body).toMatchObject({ willCreate: 1 });
    expect(await p().googleContactsSkip.count()).toBe(1);
    // Automatic saving needs a first apply.
    expect(await code(http().patch(`${A}/settings`).set(bearer(sa)).send({ autoSync: true }))).toEqual([409, 'APPLY_FIRST']);
  });

  it('apply: reads Google again; changed since the dry run → left as it is; creates and renames recorded', async () => {
    // The owner renamed Catherine's contact in Google after the dry run.
    const cath = fake.byName('Catherine KAZIBERA')[0];
    fake.edit(cath.resourceName, 'Cathy K');
    fake.calls.length = 0;
    const run = (await http().post(`${A}/runs/${first}/apply`).set(bearer(sa)).expect(201)).body;
    applyId = run.id;
    expect(run).toMatchObject({ kind: 'APPLY', status: 'RUNNING', sourceRunId: first });
    await applying().idle();
    const done = (await http().get(`${A}/runs/${applyId}`).set(bearer(sa)).expect(200)).body;
    expect(done).toMatchObject({ status: 'SUCCEEDED', counts: { toApply: 3, created: 1, renamed: 1, changed: 1, failed: 0 } });
    expect([...new Set(fake.calls)].sort()).toEqual(['createContacts', 'listContacts', 'updateContact']);
    // In Google: Jean created with the LMS key; "Mama" renamed, its other data kept; Catherine untouched.
    const jean = fake.byName('GS Kigali T Jean de Dieu MUNEZERO');
    expect(jean).toHaveLength(1);
    expect(jean[0].clientData).toEqual([{ key: CLIENT_DATA_KEY, value: expect.stringMatching(/^rof-lms:/) }]);
    const patrick = fake.byName('Lycee de Kigali T Patrick NIYONZIMA')[0];
    expect(patrick.clientData).toEqual([{ key: 'other', value: 'kept' }, { key: CLIENT_DATA_KEY, value: expect.any(String) }]);
    expect(fake.find(cath.resourceName)!.names[0].displayName).toBe('Cathy K');
    const rows = await proposals(first);
    expect(rows.map((r) => [r.fullName, r.result])).toEqual([
      ['Catherine KAZIBERA', 'CHANGED'], ['Jean de Dieu MUNEZERO', 'DONE'], ['Emmanuel HABIMANA', null], ['Alice UWASE', null], ['Patrick NIYONZIMA', 'DONE'],
    ]);
    expect(by(rows, 'Catherine KAZIBERA').resultDetail).toContain('now "Cathy K"');
    const changes = (await http().get(`${A}/runs/${applyId}/changes`).set(bearer(sa)).expect(200)).body;
    expect(changes.data.map((c: any) => [c.kind, c.status, c.newName, c.previousName])).toEqual([
      ['CREATED', 'DONE', 'GS Kigali T Jean de Dieu MUNEZERO', null],
      ['RENAMED', 'DONE', 'Lycee de Kigali T Patrick NIYONZIMA', 'Mama'],
    ]);
    // Once only; no more choices on it.
    expect(await code(http().post(`${A}/runs/${first}/apply`).set(bearer(sa)))).toEqual([409, 'RUN_ALREADY_APPLIED']);
    expect(await code(http().post(`${A}/runs/${first}/choices`).set(bearer(sa)).send({ ids: [rows[0].id], choice: 'SKIP' }))).toEqual([409, 'RUN_ALREADY_APPLIED']);
    expect((await http().get(A).set(bearer(sa)).expect(200)).body).toMatchObject({ latestApply: { id: applyId, status: 'SUCCEEDED' }, autoSync: { on: false, canSwitchOn: true } });
    expect(await p().auditLog.count({ where: { action: 'GOOGLE_CONTACTS_APPLIED' } })).toBe(1);
  });

  let second = '';
  it('the next dry run: what was saved is correct, the skip is remembered, the changed contact needs review; only the latest dry run is applied', async () => {
    second = await dryRun();
    const rows = await proposals(second);
    expect(rows.map((r) => [r.fullName, r.action, r.reason])).toEqual([
      ['Catherine KAZIBERA', 'REVIEW', 'DIFFERENT_NAME'],
      ['Jean de Dieu MUNEZERO', 'NONE', 'ALREADY_CORRECT'],
      ['Emmanuel HABIMANA', 'NONE', 'ALREADY_CORRECT'],
      ['Alice UWASE', 'SKIP', 'OWNER_SKIPPED'],
      ['Patrick NIYONZIMA', 'NONE', 'ALREADY_CORRECT'],
    ]);
    expect(await code(http().post(`${A}/runs/${second}/apply`).set(bearer(sa)))).toEqual([400, 'NOTHING_TO_APPLY']);
    // A third dry run makes the second one old.
    const third = await dryRun();
    expect(await code(http().post(`${A}/runs/${second}/apply`).set(bearer(sa)))).toEqual([409, 'NOT_LATEST_DRY_RUN']);
    second = third;
  });

  it('undo: the old name back, the created contact deleted — but a contact changed in Google since is left as it is', async () => {
    // The owner edits Patrick's contact after the apply: the undo leaves it.
    const pat = fake.byName('Lycee de Kigali T Patrick NIYONZIMA')[0];
    fake.edit(pat.resourceName, 'Patrick N (Lycee)');
    expect(await code(http().post(`${A}/runs/${second}/undo`).set(bearer(sa)))).toEqual([400, 'NOTHING_TO_UNDO']);
    expect(await code(http().post(`${A}/runs/${applyId}/undo`).set(bearer(admin)))).toEqual([403, 'PERMISSION_REQUIRED']);
    expect((await http().post(`${A}/runs/${applyId}/undo`).set(bearer(sa)).expect(200)).body).toEqual({ id: applyId, undoing: 2 });
    await applying().idle();
    expect(fake.byName('GS Kigali T Jean de Dieu MUNEZERO')).toHaveLength(0);
    expect(fake.find(pat.resourceName)!.names[0].displayName).toBe('Patrick N (Lycee)');
    const run = (await http().get(`${A}/runs/${applyId}`).set(bearer(sa)).expect(200)).body;
    expect(run).toMatchObject({ undoneAt: expect.any(String), counts: { created: 1, undo: { undone: 1, kept: 1, failed: 0, left: 0 } } });
    const changes = (await http().get(`${A}/runs/${applyId}/changes`).set(bearer(sa)).expect(200)).body.data;
    expect(changes.map((c: any) => [c.kind, c.status])).toEqual([['CREATED', 'UNDONE'], ['RENAMED', 'KEPT']]);
    expect(changes[1].detail).toContain('Renamed in Google since');
    expect(await code(http().post(`${A}/runs/${applyId}/undo`).set(bearer(sa)))).toEqual([400, 'NOTHING_TO_UNDO']);
  });

  it('undo of a rename nobody touched: the old name and data come back', async () => {
    // A fresh dry run + apply renaming a nameless contact, then undone.
    const nameless = fake.addContact(null, [{ value: '+250788555000', canonicalForm: '+250788555000' }]);
    await addRegistration('EP Remera', ['Grace', 'MUKAMANA', '+250788555000'], ['Grace', 'MUKAMANA', '+250788555000', 'HEAD_TEACHER'], ['Eric', 'NSHUTI', '']);
    const run = await dryRun();
    const rows = await proposals(run);
    expect(by(rows, 'Grace MUKAMANA')).toMatchObject({ action: 'RENAME', reason: 'NAMELESS' });
    expect(by(rows, 'Eric NSHUTI')).toMatchObject({ action: 'SKIP', reason: 'NO_PHONE' });
    // Only Grace: Catherine (review) stays undecided.
    const apply = (await http().post(`${A}/runs/${run}/apply`).set(bearer(sa)).expect(201)).body.id;
    await applying().idle();
    expect(fake.find(nameless.resourceName)!.names[0].displayName).toBe('EP Remera HT Grace MUKAMANA');
    await http().post(`${A}/runs/${apply}/undo`).set(bearer(sa)).expect(200);
    await applying().idle();
    expect(fake.find(nameless.resourceName)).toMatchObject({ names: [], clientData: [] });
  });

  it('automatic saving: on after a first apply; new numbers only; nothing when nothing changed; off again', async () => {
    expect((await http().patch(`${A}/settings`).set(bearer(sa)).send({ autoSync: true }).expect(200)).body.autoSync).toMatchObject({ on: true });
    expect(await code(http().patch(`${A}/settings`).set(bearer(admin)).send({ autoSync: false }))).toEqual([403, 'PERMISSION_REQUIRED']);
    // A new school registers.
    await addRegistration('GS Nyamata', ['Olive', 'UWERA', '+250788777001'], ['Olive', 'UWERA', '+250788777001', 'HEAD_TEACHER'], ['Yves', 'HIRWA', '+250788777002']);
    fake.calls.length = 0;
    const runId = await applying().autoSyncIfDue();
    expect(runId).toBeTruthy();
    const run = (await http().get(`${A}/runs/${runId}`).set(bearer(sa)).expect(200)).body;
    expect(run).toMatchObject({ kind: 'AUTO', status: 'SUCCEEDED' });
    // Created: the new school's two people and Jean again (a new number for Google since the undo); Catherine (review) and
    // Grace's nameless contact and Patrick's contact (renamed by the owner) wait for the owner.
    expect(run.counts).toMatchObject({ created: 3, renamed: 0, changed: 0, failed: 0, waitingForYou: 3 });
    expect(fake.byName('GS Nyamata HT Olive UWERA')).toHaveLength(1);
    expect(fake.byName('GS Nyamata T Yves HIRWA')).toHaveLength(1);
    expect(fake.find(fake.byName('Cathy K')[0].resourceName)!.names[0].displayName).toBe('Cathy K');
    // Nothing changed since: no run.
    expect(await applying().autoSyncIfDue()).toBeNull();
    expect((await http().get(A).set(bearer(sa)).expect(200)).body).toMatchObject({ latestAuto: { id: runId }, autoSync: { on: true, lastAt: expect.any(String) } });
    expect((await http().patch(`${A}/settings`).set(bearer(sa)).send({ autoSync: false }).expect(200)).body.autoSync.on).toBe(false);
    expect(await applying().autoSyncIfDue()).toBeNull();
  });

  it('"not saved": listed, and removed to save the person again', async () => {
    const list = (await http().get(`${A}/skips`).set(bearer(sa)).expect(200)).body;
    expect(list.data.map((s: any) => [s.fullName, s.schoolName, s.label])).toEqual([['Alice UWASE', 'Lycee de Kigali', 'T']]);
    expect(await code(http().delete(`${A}/skips/${list.data[0].id}`).set(bearer(admin)))).toEqual([403, 'PERMISSION_REQUIRED']);
    await http().delete(`${A}/skips/${list.data[0].id}`).set(bearer(sa)).expect(200);
    expect(await code(http().delete(`${A}/skips/${list.data[0].id}`).set(bearer(sa)))).toEqual([404, 'NOT_FOUND']);
    const rows = await proposals(await dryRun());
    expect(by(rows, 'Alice UWASE')).toMatchObject({ action: 'REVIEW', reason: 'SAME_PHONE_DIFFERENT_NAMES' });
  });

  it('contact person = coordinating teacher on the head teacher number (owner 2026-12-25): saved as a teacher too, never mixed', async () => {
    await addRegistration('EP Gahanga', ['Bizoza', 'Pierre', '+250785220689'], ['Misago', 'Venuste', '+250785220689', 'TEACHER'], ['Misago', 'Venuste', '+250785220689']);
    const rows = (await proposals(await dryRun())).filter((r) => r.schoolName === 'EP Gahanga');
    expect(rows.map((r) => [r.targetName, r.action, r.reason])).toEqual([
      ['EP Gahanga HT Bizoza Pierre', 'CREATE', 'NEW_NUMBER'],
      ['EP Gahanga T Misago Venuste', 'CREATE', 'SHARED_WITH_HEAD_TEACHER'],
    ]);
    expect((await http().patch(`${A}/settings`).set(bearer(sa)).send({ autoSync: true }).expect(200)).body.autoSync.on).toBe(true);
    const runId = await applying().autoSyncIfDue();
    expect((await http().get(`${A}/runs/${runId}`).set(bearer(sa)).expect(200)).body.counts).toMatchObject({ created: 2, changed: 0, failed: 0 });
    expect(fake.byName('EP Gahanga HT Bizoza Pierre')).toHaveLength(1);
    expect(fake.byName('EP Gahanga T Misago Venuste')).toHaveLength(1);
    // Next time: both already correct, nothing to do, nothing to review for this school.
    expect(await applying().autoSyncIfDue()).toBeNull();
    const again = (await proposals(await dryRun())).filter((r) => r.schoolName === 'EP Gahanga');
    expect(again.map((r) => [r.fullName, r.action])).toEqual([['Bizoza Pierre', 'NONE'], ['Misago Venuste', 'NONE']]);
    await http().patch(`${A}/settings`).set(bearer(sa)).send({ autoSync: false }).expect(200);
  });

  it('Google withdraws the authorisation during an apply: the run stops, the connection asks to reconnect', async () => {
    const run = await dryRun();
    const rows = await proposals(run);
    await http().post(`${A}/runs/${run}/choices`).set(bearer(sa)).send({ ids: [by(rows, 'Catherine KAZIBERA').id], choice: 'CREATE' }).expect(200);
    const apply = (await http().post(`${A}/runs/${run}/apply`).set(bearer(sa)).expect(201)).body.id;
    fake.revokeAll();
    await applying().idle();
    expect((await http().get(`${A}/runs/${apply}`).set(bearer(sa)).expect(200)).body).toMatchObject({ status: 'FAILED', error: expect.stringContaining('Connect the account again') });
    expect((await http().get(A).set(bearer(sa)).expect(200)).body.connection.status).toBe('NEEDS_RECONNECT');
  });
});
