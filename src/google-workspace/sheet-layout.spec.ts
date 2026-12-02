import {
  CAMP_LABEL, buildLayout, cellText, cleanText, isFormula, columnLetter, hyperlink, layoutShape, parseCamp, parseGender, parseGrade, parseMark, questionShape, splitName,
} from './sheet-layout.js';

describe('Google Sheets layout rules', () => {
  const qs = [{ id: 'q-b', order: 2, maxMarks: 5 }, { id: 'q-a', order: 1, maxMarks: 10 }, { id: 'q-c', order: 3, maxMarks: 7 }];

  it('one mark column per question, in question order, with each maximum — never a fixed count', () => {
    const layout = buildLayout(qs);
    const marks = layout.filter((c) => c.group === 'MARKS');
    expect(marks.map((c) => [c.key, c.header, c.questionId, c.maxMarks])).toEqual([
      ['q1', 'Q1 (max 10)', 'q-a', 10], ['q2', 'Q2 (max 5)', 'q-b', 5], ['q3', 'Q3 (max 7)', 'q-c', 7],
    ]);
    expect(buildLayout([{ id: 'x', order: 1, maxMarks: 3 }]).filter((c) => c.group === 'MARKS')).toHaveLength(1);
    expect(buildLayout(Array.from({ length: 12 }, (_, i) => ({ id: `q${i}`, order: i + 1, maxMarks: 4 }))).filter((c) => c.group === 'MARKS')).toHaveLength(12);
  });

  it('the row id comes first; ids, totals, links and bookkeeping are protected; identity, marks, camp and remarks are editable groups', () => {
    const layout = buildLayout(qs);
    expect(layout[0]).toMatchObject({ key: 'rowId', group: 'KEY' });
    const group = (k: string) => layout.find((c) => c.key === k)!.group;
    for (const k of ['studentId', 'programme', 'examination', 'round', 'total', 'maxTotal', 'paperLink', 'selectionDate', 'lastUpdated', 'syncStatus']) expect(group(k)).toBe('PROTECTED');
    for (const k of ['studentName', 'schoolCode', 'schoolName', 'level', 'gender']) expect(group(k)).toBe('IDENTITY');
    expect([group('campStatus'), group('selectionRemarks'), group('remarks')]).toEqual(['CAMP', 'CAMP', 'REMARKS']);
    expect(new Set(layout.map((c) => c.key)).size).toBe(layout.length);
  });

  it('a changed question structure is detected', () => {
    const layout = buildLayout(qs);
    expect(layoutShape(layout)).toBe(questionShape(qs));
    expect(layoutShape(layout)).not.toBe(questionShape([...qs, { id: 'q-d', order: 4, maxMarks: 2 }]));
    expect(layoutShape(layout)).not.toBe(questionShape(qs.map((q) => (q.order === 1 ? { ...q, maxMarks: 12 } : q))));
  });

  it('column letters', () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });

  it('cell text: numbers without float noise, trimmed text, empty for nothing', () => {
    expect([cellText(8), cellText(7.25), cellText(0.1 + 0.2), cellText(' x '), cellText(null), cellText(undefined), cellText(true)]).toEqual(['8', '7.25', '0.3', 'x', '', '', 'TRUE']);
    expect(cellText(5.555)).toBe('5.555');   // never rounded into a valid mark
  });

  it('the paper link is a HYPERLINK formula with quotes escaped', () => {
    expect(hyperlink('https://drive.google.com/file/d/abc/view')).toBe('=HYPERLINK("https://drive.google.com/file/d/abc/view","Open paper")');
    expect(hyperlink('https://x/"y"', 'a"b')).toBe('=HYPERLINK("https://x/""y""","a""b")');
  });

  it('camp status: labels, codes and blank (Not assessed); anything else is refused', () => {
    expect(parseCamp('Selected for camp')).toEqual({ ok: true, value: 'SELECTED' });
    expect(parseCamp('suspected_candidate')).toEqual({ ok: true, value: 'SUSPECTED_CANDIDATE' });
    expect(parseCamp('  CONFIRMED ')).toEqual({ ok: true, value: 'CONFIRMED' });
    expect(parseCamp('')).toEqual({ ok: true, value: 'NOT_ASSESSED' });
    expect(parseCamp('maybe').ok).toBe(false);
    for (const [k, label] of Object.entries(CAMP_LABEL)) expect(parseCamp(label)).toEqual({ ok: true, value: k });
  });

  it('gender, level and marks', () => {
    expect(parseGender('female')).toEqual({ ok: true, value: 'FEMALE' });
    expect(parseGender('M')).toEqual({ ok: true, value: 'MALE' });
    expect(parseGender('other').ok).toBe(false);
    expect(parseGrade('s4')).toEqual({ ok: true, value: 'S4' });
    expect(parseGrade('Senior 6')).toEqual({ ok: true, value: 'S6' });
    expect(parseGrade('P6').ok).toBe(false);
    expect(parseMark('7.25', 10)).toEqual({ ok: true, value: 7.25 });
    expect(parseMark('7,5', 10)).toEqual({ ok: true, value: 7.5 });
    expect(parseMark('0', 10)).toEqual({ ok: true, value: 0 });
    for (const bad of ['11', '-1', '7.255', 'abc', '=1+1', '', '1e1']) expect(parseMark(bad, 10).ok).toBe(false);
  });

  it('names and free text', () => {
    expect(splitName('Aline Uwase')).toEqual({ firstName: 'Aline', lastName: 'Uwase' });
    expect(splitName('Jean de Dieu  Habimana')).toEqual({ firstName: 'Jean de Dieu', lastName: 'Habimana' });
    expect(splitName('Mononym')).toBeNull();
    expect(cleanText('a\u0000b\u0007c  ', 10)).toBe('abc');
    expect(cleanText('x'.repeat(20), 5)).toBe('xxxxx');
  });
  it('formulas are recognised (they are never accepted as data)', () => {
    expect([isFormula('=1+1'), isFormula('  =IMPORTXML("x")'), isFormula('Top 10'), isFormula('a = b'), isFormula('')]).toEqual([true, true, false, false, false]);
  });
});
