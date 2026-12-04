/**
 * Google Workspace integration, stage 2 — working copies of submitted papers in Google Drive (mocked Google, dummy
 * data). Proves: the initial backfill, one PDF per paper version named by the public code, the origin recorded (paper,
 * version, page files, SHA-256), the ORIGINAL files untouched, no duplicate uploads (repeat runs, a crash after upload),
 * failures with backoff and retry, a replaced paper getting a new Drive version while the old copy stays, unsupported
 * page formats skipped with the reason, Drive link reconciliation, the Paper link column, and access rules.
 */
import { createHash, randomUUID } from 'node:crypto';

import { PDFDocument } from 'pdf-lib';

import { StorageService } from '../src/common/storage/storage.service.js';
import { GoogleClient } from '../src/google-workspace/google-client.js';
import { PaperCopyService } from '../src/google-workspace/paper-copy.service.js';
import { SheetWriterService } from '../src/google-workspace/sheet-writer.service.js';
import { FakeGoogle } from '../src/google-workspace/testing/fake-google.js';
import { bearer, createTestApp, login, PDF, type TestContext } from './helpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4aa0000000049454e44ae426082', 'hex');
const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const GW = '/api/v1/admin/google-workspace';

describe('Google Workspace — paper copies in Drive (e2e, mocked Google)', () => {
  let ctx: TestContext;
  let fake: FakeGoogle;
  let papers: PaperCopyService;
  let sa: string, admin: string, sj: string, sj2: string, ss: string;
  let testId: string, sheetId: string, spreadsheetId: string, papersFolderId: string;
  const http = () => ctx.http();
  const p = () => ctx.prisma;
  const status = async (req: any) => { const r = await req; return [r.status, r.body?.code ?? null]; };
  const ME = (id: string) => `/api/v1/me/tests/${id}`;
  const subOf = async (studentId: string) => p().testSubmission.findUniqueOrThrow({ where: { testId_studentId: { testId, studentId } } });
  const copiesOf = async (studentId: string) => p().googleDrivePaperCopy.findMany({ where: { sheetId, submissionId: (await subOf(studentId)).id }, orderBy: { versionNumber: 'asc' } });
  const submit = async (token: string, pages: Array<[Buffer, string]>, typedAnswer?: string) => {
    const key = randomUUID();
    for (const [i, [file, name]] of pages.entries()) await http().post(`${ME(testId)}/uploads/${key}/pages/${i + 1}`).set(bearer(token)).attach('file', file, name).expect(201);
    await http().post(`${ME(testId)}/submission`).set(bearer(token)).send({ clientKey: key, typedAnswer, pageCount: pages.length }).expect(201);
  };
  const linkCell = (studentId: string) => {
    const grid = fake.grid(spreadsheetId);
    const header = grid[0] as string[];
    return grid.find((r) => r[header.indexOf('Student ID')] === studentId)?.[header.indexOf('Paper link')];
  };

  beforeAll(async () => {
    process.env.GOOGLE_WORKSPACE_ENABLED = 'true';
    ctx = await createTestApp();
    fake = new FakeGoogle();
    fake.addSharedDrive('drive-test', 'ROF Test Drive');
    ctx.app.get(GoogleClient).useForTests(fake);
    papers = ctx.app.get(PaperCopyService);
    const maths = (await p().discipline.findUniqueOrThrow({ where: { code: 'MATHEMATICS' } })).id;
    const hash = (await p().user.findUniqueOrThrow({ where: { id: ctx.ids.admin } })).passwordHash;
    await p().user.create({ data: { username: 'gp.sa', firstName: 'Super', lastName: 'Admin', email: 'gp.sa@test.local', role: 'SUPER_ADMIN', passwordHash: hash, activatedAt: new Date() } });
    sa = await login(ctx, 'gp.sa');
    admin = await login(ctx, 'admin');
    [sj, sj2, ss] = [await login(ctx, 'student.j'), await login(ctx, 'student.j2'), await login(ctx, 'student.s')];
    const res = await http().post('/api/v1/admin/tests').set(bearer(admin)).send({
      title: 'Mathematics Round 2', subjectId: maths, division: 'ALL', answerFormat: 'BOTH', opensAt: minutes(-60), closesAt: minutes(120), maxMarks: 10,
      questions: [{ prompt: 'Q1', maxMarks: 6 }, { prompt: 'Q2', maxMarks: 4 }],
    }).expect(201);
    testId = res.body.id;
    await http().put(`/api/v1/admin/tests/${testId}/files/marking-guide`).set(bearer(admin)).attach('file', PDF, 'guide.pdf').expect(200);
    await http().post(`/api/v1/admin/tests/${testId}/publish`).set(bearer(admin)).expect(200);
    await submit(sj, [[PNG, 'photo.png'], [PDF, 'scan.pdf']], 'My working is on the pages.');
    await submit(sj2, [[PNG, 'photo.png']]);
    await submit(ss, [], 'Only a typed answer: x = 4.');
    // student.j2's page as if it had been stored in a format pdf-lib cannot embed (test-only change of metadata).
    const page = await p().testAnswerPage.findFirstOrThrow({ where: { testId, studentId: ctx.ids.studentJunior2 } });
    await p().fileObject.update({ where: { id: page.fileId }, data: { mimeType: 'image/heic' } });

    await http().put(`${GW}/connection`).set(bearer(sa)).send({ sharedDriveId: 'drive-test' }).expect(200);
    sheetId = (await http().post(`${GW}/sheets`).set(bearer(sa)).send({ testId, year: 2026, roundLabel: 'Round 2' }).expect(202)).body.id;
    await ctx.app.get(SheetWriterService).idle();
    const sheet = await p().googleSheet.findUniqueOrThrow({ where: { id: sheetId } });
    expect(sheet.status).toBe('ACTIVE');
    spreadsheetId = sheet.spreadsheetId!; papersFolderId = sheet.papersFolderId!;
  }, 180_000);

  afterAll(async () => {
    delete process.env.GOOGLE_WORKSPACE_ENABLED;
    ctx?.app.get(GoogleClient).useForTests(null);
    await ctx?.app.close();
  });

  it('Super Administrators only', async () => {
    expect((await http().post(`${GW}/sheets/${sheetId}/papers/backfill`).set(bearer(admin))).status).toBe(403);
    expect((await http().get(`${GW}/sheets/${sheetId}/papers`).set(bearer(sj))).status).toBe(403);
  });

  it('the background worker does nothing while WORKERS_ENABLED=false (this suite drives it explicitly)', async () => {
    await papers.tick();
    expect(await p().googleDrivePaperCopy.count()).toBe(0);
  });

  it('backfill: one PDF per paper named by its public code, its origin recorded; the originals untouched; the Paper link filled', async () => {
    const pagesBefore = await p().testAnswerPage.findMany({ where: { testId }, include: { file: true }, orderBy: { id: 'asc' } });
    const bytesBefore = await Promise.all(pagesBefore.map((x) => ctx.app.get(StorageService).read(x.file.storageKey)));
    const r = (await http().post(`${GW}/sheets/${sheetId}/papers/backfill`).set(bearer(sa)).expect(202)).body;
    expect(r.added).toBe(3);
    await papers.idle();
    const list = (await http().get(`${GW}/sheets/${sheetId}/papers`).set(bearer(sa)).expect(200)).body;
    expect(list.counts).toEqual({ COPIED: 2, SKIPPED: 1 });

    const [j] = await copiesOf(ctx.ids.studentJunior);
    const subJ = await subOf(ctx.ids.studentJunior);
    expect(j).toMatchObject({ status: 'COPIED', versionNumber: 1, publicCode: subJ.publicCode, versionId: subJ.currentVersionId, attempts: 1 });
    expect(j.pageFileIds).toEqual(pagesBefore.filter((x) => x.studentId === ctx.ids.studentJunior).sort((a, b) => a.pageNumber - b.pageNumber).map((x) => x.fileId));
    const file = fake.files.get(j.driveFileId!)!;
    expect(file.name).toBe(`${subJ.publicCode} v1.pdf`);
    expect(file.parents).toEqual([papersFolderId]);
    expect(file.appProperties).toEqual({ rofPaperCopy: j.id, rofSubmissionId: subJ.id, rofVersionId: subJ.currentVersionId });
    expect(createHash('sha256').update(file.data!).digest('hex')).toBe(j.pdfSha256);
    const pdf = await PDFDocument.load(file.data!);
    expect(pdf.getPageCount()).toBe(1 + 1 + (await PDFDocument.load(PDF)).getPageCount());   // cover/typed + photo + the scanned PDF
    expect(pdf.getTitle()).toBe(`Paper ${subJ.publicCode} v1`);

    const [s] = await copiesOf(ctx.ids.studentSenior);
    expect(s.status).toBe('COPIED');
    const [j2] = await copiesOf(ctx.ids.studentJunior2);
    expect(j2).toMatchObject({ status: 'SKIPPED', driveFileId: null });
    expect(j2.lastError).toContain('image/heic');

    // The originals: same rows, same bytes, same hashes.
    const pagesAfter = await p().testAnswerPage.findMany({ where: { testId }, include: { file: true }, orderBy: { id: 'asc' } });
    expect(pagesAfter.map((x) => [x.id, x.fileId, x.file.storageKey, x.file.sha256])).toEqual(pagesBefore.map((x) => [x.id, x.fileId, x.file.storageKey, x.file.sha256]));
    const bytesAfter = await Promise.all(pagesAfter.map((x) => ctx.app.get(StorageService).read(x.file.storageKey)));
    expect(bytesAfter.map((b) => b.toString('hex'))).toEqual(bytesBefore.map((b) => b.toString('hex')));

    // The spreadsheet links to the Drive copy (restricted: it opens for people with access to the papers folder).
    expect(linkCell(ctx.ids.studentJunior)).toBe(`=HYPERLINK("${j.driveUrl}","Open paper")`);
    expect(linkCell(ctx.ids.studentJunior2)).toBeFalsy();
    expect(fake.permissionsOf(file.id)).toEqual([]);   // no per-file sharing, never "anyone": access comes from the folder
    expect(await p().auditLog.count({ where: { action: 'GOOGLE_PAPER_COPIED' } })).toBe(2);
  });

  it('never twice: a repeated backfill adds nothing; a crash after the upload reuses the uploaded file', async () => {
    const files = fake.files.size;
    expect((await http().post(`${GW}/sheets/${sheetId}/papers/backfill`).set(bearer(sa)).expect(202)).body.added).toBe(0);
    await papers.idle();
    expect(fake.files.size).toBe(files);
    // As if the process had died between "uploaded to Drive" and "recorded here".
    const [j] = await copiesOf(ctx.ids.studentJunior);
    await p().googleDrivePaperCopy.update({ where: { id: j.id }, data: { status: 'PENDING', driveFileId: null, driveUrl: null } });
    await papers.sweep();
    const [again] = await copiesOf(ctx.ids.studentJunior);
    expect([again.status, again.driveFileId]).toEqual(['COPIED', j.driveFileId]);
    expect(fake.files.size).toBe(files);
  });

  it('a replaced paper: Google fails first (backoff, reason kept), then the new version is copied; the old copy stays in Drive, the link moves', async () => {
    const subS = await subOf(ctx.ids.studentSenior);
    await http().post(`/api/v1/admin/tests/${testId}/submissions/${subS.id}/resubmission`).set(bearer(admin)).send({ reason: 'Unreadable scan' }).expect(200);
    await submit(ss, [[PNG, 'page.png']], 'Corrected: x = 5.');
    fake.failNext('uploadFile', 503, 10);
    await papers.sweep();
    let [v1, v2] = await copiesOf(ctx.ids.studentSenior);
    expect(v1.status).toBe('COPIED');
    expect(v2).toMatchObject({ status: 'FAILED', versionNumber: 2, attempts: 1 });
    expect(v2.lastError).toContain('Injected 503');
    expect(v2.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await http().get(GW).set(bearer(sa)).expect(200)).body.totals).toMatchObject({ papersCopied: 2, papersFailed: 1, papersSkipped: 1 });
    // Not due yet: the next sweep leaves it alone.
    fake.failNext('uploadFile', 0, 0);
    (fake as any).failures = [];
    await papers.sweep();
    expect((await copiesOf(ctx.ids.studentSenior))[1].attempts).toBe(1);
    // Due now: copied.
    await p().googleDrivePaperCopy.update({ where: { id: v2.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await papers.sweep();
    [v1, v2] = await copiesOf(ctx.ids.studentSenior);
    expect([v1.status, v2.status]).toEqual(['SUPERSEDED', 'COPIED']);
    expect(fake.files.get(v1.driveFileId!)?.trashed).toBe(false);       // the older copy is kept
    expect(fake.files.get(v2.driveFileId!)!.name).toBe(`${subS.publicCode} v2.pdf`);
    expect(linkCell(ctx.ids.studentSenior)).toBe(`=HYPERLINK("${v2.driveUrl}","Open paper")`);
  });

  it('retry: a skipped paper is copied once its pages can be combined', async () => {
    const [j2] = await copiesOf(ctx.ids.studentJunior2);
    expect(await status(http().post(`${GW}/papers/${(await copiesOf(ctx.ids.studentJunior))[0].id}/retry`).set(bearer(sa)))).toEqual([409, 'PAPER_COPY_NOT_RETRYABLE']);
    const page = await p().testAnswerPage.findFirstOrThrow({ where: { testId, studentId: ctx.ids.studentJunior2 } });
    await p().fileObject.update({ where: { id: page.fileId }, data: { mimeType: 'image/png' } });
    await http().post(`${GW}/papers/${j2.id}/retry`).set(bearer(sa)).expect(202);
    await papers.idle();
    expect((await copiesOf(ctx.ids.studentJunior2))[0].status).toBe('COPIED');
    expect(linkCell(ctx.ids.studentJunior2)).toContain('HYPERLINK');
  });

  it('reconcile: a Drive copy deleted by someone is copied again and its link rewritten', async () => {
    const [j] = await copiesOf(ctx.ids.studentJunior);
    fake.trash(j.driveFileId!);
    const r = (await http().post(`${GW}/sheets/${sheetId}/papers/reconcile`).set(bearer(sa)).expect(200)).body;
    expect(r).toMatchObject({ checked: 3, missing: 1, copied: 1 });   // the current copies (the superseded one is history)
    const [again] = await copiesOf(ctx.ids.studentJunior);
    expect(again.status).toBe('COPIED');
    expect(again.driveFileId).not.toBe(j.driveFileId);
    expect(linkCell(ctx.ids.studentJunior)).toBe(`=HYPERLINK("${again.driveUrl}","Open paper")`);
  });

  it('regenerating the spreadsheet keeps the paper links', async () => {
    await http().post(`${GW}/sheets/${sheetId}/regenerate`).set(bearer(sa)).expect(202);
    await ctx.app.get(SheetWriterService).idle();
    const [j] = await copiesOf(ctx.ids.studentJunior);
    expect(linkCell(ctx.ids.studentJunior)).toBe(`=HYPERLINK("${j.driveUrl}","Open paper")`);
  });

  it('a production instance copies no real paper before the data-protection review', async () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(await status(http().post(`${GW}/sheets/${sheetId}/papers/backfill`).set(bearer(sa)))).toEqual([403, 'DATA_PROTECTION_REVIEW_PENDING']);
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});
