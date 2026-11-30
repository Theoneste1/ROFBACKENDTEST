/**
 * Programme marks report documents (owner 2026-11-29): the same computed report as the preview, as
 *   - Excel: Student Performance, Question Analysis, Marking Details and Summary sheets (ROF header, frozen headings,
 *     filters, readable widths);
 *   - PDF (landscape A4, the existing ROF report renderer: repeated headings, page numbers, confidentiality line) for the
 *     whole test, and an individual student's report.
 * Pure functions of the computed report; the service decides who may have it and which rows are in it.
 */
import ExcelJS from 'exceljs';
import { kigali, renderPdf, type Cell, type ReportDocument } from '../custom-reports/report-documents.js';
import { ROF_LOGO_PNG } from '../custom-reports/rof-logo.js';
import { DASH, markText } from './marks-report.js';
import type { MarksReportsService } from './marks-reports.service.js';

type Built = Awaited<ReturnType<MarksReportsService['build']>>;

const BRAND_ARGB = 'FF00428C';
const CONFIDENTIAL = 'Confidential: contains student information and marks. For authorised ROF staff only.';
const v = (s: string | null | undefined) => (s === null || s === undefined || s === '' ? DASH : s);
const pct = (n: number | null) => (n === null ? DASH : `${n}%`);

export function reportTitle(b: Built, student?: string): string {
  const t = b.header.tests.length === 1 ? b.header.tests[0].title : `${b.header.tests.length} tests`;
  return student ? `${b.header.programme.name} — ${student} — ${t}` : `${b.header.programme.name} — ${t} — Student Performance Report`;
}

export function reportLines(b: Built): string[] {
  const levels = [...new Set(b.header.tests.map((t) => t.level).filter(Boolean))].join(', ') || DASH;
  return [
    `Programme: ${b.header.programme.name}`,
    `Test(s): ${b.header.tests.map((t) => t.title).join('; ')}`,
    `Olympiad level: ${levels}`,
    `Examination period: ${kigali(new Date(b.header.period.from), false)} – ${kigali(new Date(b.header.period.to), false)}`,
  ];
}

function filterLines(b: Built): string[] {
  const f = b.header.filters as Record<string, unknown>;
  return Object.entries(f).filter(([, x]) => x !== undefined && x !== null && x !== '').map(([k, x]) => `${k}: ${String(x)}`);
}

function headerRows(ws: ExcelJS.Worksheet, logo: number, title: string, lines: string[], generated: string, cols: number) {
  ws.addImage(logo, { tl: { col: 0, row: 0 }, ext: { width: 44, height: 44 } });
  const put = (r: number, text: string, font: Partial<ExcelJS.Font>) => {
    ws.mergeCells(r, 2, r, Math.max(cols, 4));
    const c = ws.getCell(r, 2);
    c.value = text; c.font = font;
  };
  put(1, 'RWANDA OLYMPIAD FOUNDATION', { bold: true, size: 9, color: { argb: BRAND_ARGB } });
  put(2, title, { bold: true, size: 14, color: { argb: 'FF0F172A' } });
  put(3, lines.join('  ·  '), { size: 9, color: { argb: 'FF475569' } });
  put(4, `${generated}  ·  ${CONFIDENTIAL}`, { size: 9, italic: true, color: { argb: 'FF475569' } });
  ws.getRow(2).height = 22;
}

function table(ws: ExcelJS.Worksheet, startRow: number, headers: string[], rows: Cell[][]) {
  const head = ws.getRow(startRow);
  headers.forEach((h, i) => {
    const c = head.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_ARGB } };
    c.alignment = { vertical: 'middle', wrapText: true };
  });
  head.height = 22;
  rows.forEach((r, ri) => {
    const row = ws.getRow(startRow + 1 + ri);
    r.forEach((x, i) => {
      const c = row.getCell(i + 1);
      c.value = x === null || x === undefined ? DASH : (x as ExcelJS.CellValue);
      if (typeof x === 'number') c.alignment = { horizontal: 'right' };
      if (ri % 2) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    });
  });
  if (headers.length) ws.autoFilter = { from: { row: startRow, column: 1 }, to: { row: startRow + Math.max(rows.length, 1), column: headers.length } };
  ws.views = [{ state: 'frozen', ySplit: startRow }];
  headers.forEach((h, i) => {
    const longest = Math.max(h.length, ...rows.slice(0, 500).map((r) => String(r[i] ?? DASH).length));
    ws.getColumn(i + 1).width = Math.min(48, Math.max(8, longest + 2));
  });
}

/** Number cells stay numbers in Excel (filterable, summable); "—" stays text. */
const num = (n: number | null): Cell => (n === null ? DASH : n);

type Row = Built['rows'][number];
export const OPEN_PAPER = 'Open paper';
/** The columns after the total (owner §13 order), as text; the Submitted Paper cell reads "Open paper" and links to it. */
function tailCells(b: Built, r: Row): Cell[] {
  return b.tail.map((t) => {
    switch (t.key) {
      case 'suspectedCheating': return r.flags.cheatingLabel;
      case 'cheatingNote': return v(r.flags.cheatingNote ?? null);
      case 'comingToCamp': return r.flags.campLabel;
      case 'submittedPaper': return OPEN_PAPER;
    }
  });
}

export async function renderMarksXlsx(b: Built, generatedBy: string, at: Date, opts: { showStatus?: boolean }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ROF LMS'; wb.company = 'Rwanda Olympiad Foundation'; wb.created = at;
  const logo = wb.addImage({ buffer: ROF_LOGO_PNG as unknown as ExcelJS.Buffer, extension: 'png' });
  const title = reportTitle(b);
  const lines = [...reportLines(b), ...filterLines(b)];
  const generated = `Generated by ${generatedBy} on ${kigali(at)} (Kigali time)`;

  // Sheet 1 — Student Performance
  const s1 = wb.addWorksheet('Student Performance');
  // Owner §13 order: student information, question marks and marking details, total, Suspected to Cheat, Coming to Camp,
  // Submitted Paper (last, "Open paper" linking to the paper in the LMS).
  const h1 = [...b.columns.map((c) => c.label), ...b.questions.map((q) => q.label),
    ...(opts.showStatus ? b.questions.map((q) => `Q${q.order} status`) : []), 'Marking progress', `Total (${b.summary.maxTotal})`,
    ...b.tail.map((t) => t.label)];
  const r1: Cell[][] = b.rows.map((r) => [
    ...b.columns.map((c) => v(r.info[c.key])), ...r.cells.map((c) => num(c.approved)),
    ...(opts.showStatus ? r.cells.map((c) => c.stateLabel) : []), r.progressLabel, num(r.total),
    ...tailCells(b, r),
  ]);
  headerRows(s1, logo, title, lines, `${generated} · ${b.rows.length} students`, h1.length);
  table(s1, 6, h1, r1);
  const paperCol = b.tail.findIndex((t) => t.key === 'submittedPaper');
  if (paperCol >= 0) {
    const col = h1.length - b.tail.length + paperCol + 1;
    b.rows.forEach((r, i) => {
      const c = s1.getRow(7 + i).getCell(col);
      c.value = { text: OPEN_PAPER, hyperlink: r.paperUrl, tooltip: `Open paper ${r.paperCode} in the ROF LMS (sign-in required)` };
      c.font = { color: { argb: BRAND_ARGB }, underline: true };
    });
  }

  // Sheet 2 — Question Analysis
  const s2 = wb.addWorksheet('Question Analysis');
  const h2 = ['Question', 'Question text', 'Maximum', 'Submitted', 'Approved', 'Awaiting', 'Average', 'Highest', 'Lowest', 'Zero (count)', 'Zero (% of approved)', 'Full marks (count)', 'Full marks (% of approved)'];
  const r2: Cell[][] = b.analysis.map((a) => [`Q${a.order}`, a.prompt, a.maxMarks, a.submitted, a.approved, a.awaiting, num(a.average), num(a.highest), num(a.lowest), a.zeroCount, pct(a.zeroPercent), a.fullCount, pct(a.fullPercent)]);
  headerRows(s2, logo, `${title} — Question analysis`, [b.summary.population], generated, h2.length);
  table(s2, 6, h2, r2);

  // Sheet 3 — Marking Details (one row per student and question)
  const s3 = wb.addWorksheet('Marking Details');
  const h3 = ['Student', 'Paper code', 'Question', 'Maximum', 'First marker', 'First proposed', 'First status', 'Second marker', 'Second proposed', 'Head Coach decision', 'Head Coach', 'Head Coach mark', 'Final approved', 'Status'];
  const r3: Cell[][] = [];
  for (const r of b.rows) {
    (r.details ?? []).forEach((d, i) => {
      const q = b.questions[i];
      r3.push([
        v(r.info.fullName ?? r.paperCode), r.paperCode, `Q${d.order}`, q?.maxMarks ?? null,
        v(d.first?.by), d.first ? markText(d.first.marks) : DASH, v(d.first?.status ? d.first.status.charAt(0) + d.first.status.slice(1).toLowerCase() : null),
        v(d.second?.by), d.second ? markText(d.second.marks) : DASH,
        v(d.headCoach?.how), v(d.headCoach?.by), d.headCoach ? markText(d.headCoach.marks) : DASH,
        markText(d.final), r.cells[i]?.stateLabel ?? DASH,
      ]);
    });
  }
  headerRows(s3, logo, `${title} — Marking details`, ['Proposed marks are never final; "Final approved" is the mark used in the result.'], generated, h3.length);
  table(s3, 6, h3, r3);

  // Summary
  const s4 = wb.addWorksheet('Summary');
  headerRows(s4, logo, `${title} — Summary`, lines, generated, 4);
  const sum: Cell[][] = [
    ['Students who submitted', b.summary.submitted], ['Schools represented', b.summary.schools],
    ['Fully marked (official total available)', b.summary.fullyMarked], ['Awaiting completion of marking', b.summary.awaiting],
    ...b.summary.suspectedCheating.map((x): Cell[] => [`Suspected to Cheat: ${x.label}`, x.students]),
    ...b.summary.comingToCamp.map((x): Cell[] => [`Coming to Camp: ${x.label}`, x.students]),
  ];
  table(s4, 6, ['Figure', 'Value'], sum);
  let row = 8 + sum.length;
  const block = (label: string, headers: string[], rows: Cell[][]) => {
    s4.getCell(row, 1).value = label; s4.getCell(row, 1).font = { bold: true, size: 12 };
    row += 1;
    const head = s4.getRow(row);
    headers.forEach((h, i) => { const c = head.getCell(i + 1); c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_ARGB } }; });
    for (const r of rows) { row += 1; r.forEach((x, i) => { s4.getCell(row, i + 1).value = x as ExcelJS.CellValue; }); }
    row += 2;
  };
  block('Official totals of fully marked students (share of the maximum)', ['Band', 'Students'], b.summary.distribution.map((d) => [d.band, d.students]));
  block('By school', ['School', 'Students', 'Fully marked', 'Average total'], b.summary.bySchool.map((g) => [g.group, g.students, g.fullyMarked, num(g.averageTotal)]));
  block('By level (class)', ['Level', 'Students', 'Fully marked', 'Average total'], b.summary.byLevel.map((g) => [g.group, g.students, g.fullyMarked, num(g.averageTotal)]));
  s4.getColumn(1).width = 44; s4.getColumn(2).width = 14; s4.getColumn(3).width = 14; s4.getColumn(4).width = 14;

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** The whole test as a PDF: chosen columns, one column per question, the official total, progress; summary boxes. */
export function renderMarksPdf(b: Built, generatedBy: string, at: Date): Promise<Buffer> {
  const doc: ReportDocument = {
    title: reportTitle(b),
    description: reportLines(b).join(' · '),
    source: 'Programme marks report (final approved marks; "—" = not marked or not yet approved)',
    filters: filterLines(b),
    generatedBy, generatedAt: at,
    headers: [...b.columns.map((c) => c.label), ...b.questions.map((q) => q.label), 'Progress', `Total (${b.summary.maxTotal})`, ...b.tail.map((t) => t.label)],
    rows: b.rows.map((r) => [...b.columns.map((c) => v(c.key === 'submittedAt' && r.info[c.key] ? kigali(new Date(r.info[c.key]!)) : r.info[c.key])), ...r.cells.map((c) => c.text), r.progressLabel, r.totalText, ...tailCells(b, r)]),
    links: b.rows.map((r) => [...b.columns.map(() => null), ...r.cells.map(() => null), null, null, ...b.tail.map((t) => (t.key === 'submittedPaper' ? r.paperUrl : null))]),
    summary: [
      { label: 'Marking', counts: [{ value: 'Students who submitted', count: b.summary.submitted }, { value: 'Fully marked', count: b.summary.fullyMarked }, { value: 'Awaiting completion', count: b.summary.awaiting }, { value: 'Schools represented', count: b.summary.schools }] },
      { label: 'Official totals (fully marked)', counts: b.summary.distribution.map((d) => ({ value: d.band, count: d.students })) },
      { label: 'By level', counts: b.summary.byLevel.map((g) => ({ value: g.group, count: g.students })) },
      { label: 'Suspected to Cheat', counts: b.summary.suspectedCheating.map((x) => ({ value: x.label, count: x.students })) },
      { label: 'Coming to Camp', counts: b.summary.comingToCamp.map((x) => ({ value: x.label, count: x.students })) },
    ],
  };
  return renderPdf(doc);
}

/** One student's report: each question, its maximum, the student's final approved mark and its state; the total. */
export function renderStudentPdf(b: Built, generatedBy: string, at: Date): Promise<Buffer> {
  const r = b.rows[0];
  const name = v(r.info.fullName ?? null) === DASH ? r.paperCode : r.info.fullName!;
  const doc: ReportDocument = {
    title: reportTitle(b, name),
    description: [...reportLines(b), ...b.columns.filter((c) => c.key !== 'fullName').map((c) => `${c.label}: ${v(r.info[c.key])}`)].join(' · '),
    source: 'Individual student report (final approved marks; "—" = not marked or not yet approved)',
    filters: [`Paper ${r.paperCode}`],
    generatedBy, generatedAt: at,
    headers: ['Question', 'Maximum', 'Mark', 'Marking state'],
    rows: [...b.questions.map((q, i) => [`Question ${q.order}`, q.maxMarks, r.cells[i]?.text ?? DASH, r.cells[i]?.stateLabel ?? DASH] as Cell[]),
      ['Total', b.summary.maxTotal, r.totalText, r.progressLabel]],
    summary: [],
  };
  return renderPdf(doc);
}
