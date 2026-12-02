import { decide, idempotencyKey, noticeSignature, norm, signatureMatches } from './sync-rules.js';

describe('synchronisation rules (three-way)', () => {
  it('nothing changed → nothing; only the LMS changed → write it to the sheet', () => {
    expect(decide('Selected for camp', 'Selected for camp', 'Selected for camp')).toEqual({ kind: 'NONE' });
    expect(decide('Not assessed', 'Not assessed', 'Recommended for camp')).toEqual({ kind: 'LMS_TO_SHEET' });
  });

  it('only the sheet changed → a spreadsheet edit; both to the same value → accepted', () => {
    expect(decide('Not assessed', 'Selected for camp', 'Not assessed')).toEqual({ kind: 'SHEET_EDIT' });
    expect(decide('Not assessed', 'Selected for camp', 'Selected for camp')).toEqual({ kind: 'SAME' });
  });

  it('both changed to different values → CONFLICT (the LMS value is never silently overwritten)', () => {
    expect(decide('School A', 'School B', 'School C')).toEqual({ kind: 'CONFLICT' });
  });

  it('spacing noise from pasting is not an edit', () => {
    expect(norm('  Aline   Uwase ')).toBe('Aline Uwase');
    expect(decide('Aline Uwase', ' Aline  Uwase', 'Aline Uwase')).toEqual({ kind: 'NONE' });
  });

  it('the same edit seen twice has the same idempotency key; any difference gives another', () => {
    const k = idempotencyKey('s1', 'sub1', 'campStatus', 'Not assessed', 'Selected for camp');
    expect(idempotencyKey('s1', 'sub1', 'campStatus', 'Not assessed', ' Selected  for camp ')).toBe(k);
    for (const other of [
      idempotencyKey('s2', 'sub1', 'campStatus', 'Not assessed', 'Selected for camp'),
      idempotencyKey('s1', 'sub2', 'campStatus', 'Not assessed', 'Selected for camp'),
      idempotencyKey('s1', 'sub1', 'remarks', 'Not assessed', 'Selected for camp'),
      idempotencyKey('s1', 'sub1', 'campStatus', 'Recommended for camp', 'Selected for camp'),
      idempotencyKey('s1', 'sub1', 'campStatus', 'Not assessed', 'Confirmed attendance'),
    ]) expect(other).not.toBe(k);
  });

  it('change notices: HMAC over the fields; constant-time comparison refuses anything else', () => {
    const n = { timestamp: '1764590000', spreadsheetId: 'abc', nonce: 'n1', editor: 'x@rwandaolympiadfoundation.org' };
    const sig = noticeSignature('s'.repeat(40), n);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(signatureMatches(sig, sig)).toBe(true);
    expect(signatureMatches(sig, noticeSignature('t'.repeat(40), n))).toBe(false);
    expect(signatureMatches(sig, noticeSignature('s'.repeat(40), { ...n, editor: 'other@example.org' }))).toBe(false);
    expect(signatureMatches(sig, 'not-hex')).toBe(false);
    expect(signatureMatches(sig, '')).toBe(false);
  });
});
