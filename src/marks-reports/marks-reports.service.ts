/**
 * Programme marks report (owner 2026-11-29): Mathematics, Physics and Computing, each on its own — every student who
 * SUBMITTED the chosen test(s), the student information columns the user chose (in their order), one column per question
 * with the FINAL APPROVED mark ("—" when there is none; 0 only for a real approved zero), the official total only when
 * every question is approved (and then exactly the results system's total), each question's marking state, the marking
 * details (first and second proposals, the Head Coach's decision, the final mark), the question analysis and summaries.
 *
 * Read-only: it reads the existing marking records of both modes and changes nothing. Who: Administrators and Super
 * Administrators every programme, a Head Coach the programmes they head (tests.viewResults, checked here per programme);
 * Coaches and Teachers have no access. Saved layouts are stored as custom reports of the hidden source MARKS_TEMPLATE
 * (no new table): name, description, programme, the columns in order and the presentation options.
 */
import { NOT_ARCHIVED } from '../users/not-archived.js';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { AccessService } from '../common/access/access.service.js';
import { isAdmin, isCoach } from '../common/access/roles.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toMarks } from '../test-management/marks.js';
import {
  ANALYSIS_POPULATION, BANDS, DASH, PROGRESS_LABEL, STATE_LABEL, analyseQuestion, markText, officialTotal, paperProgress, paperState,
  questionTaskState, summariseBy, totalBand, type PaperProgress, type QuestionAnalysis, type QuestionCell, type QuestionState,
} from './marks-report.js';
import {
  DEFAULT_COLUMNS, GRADES, HIDDEN_COLUMNS, OFFERED_COLUMNS, STUDENT_COLUMNS, type MarksReportConditionDto, type MarksReportExportDto, type MarksReportRequestDto, type MarksReportTemplateDto, type StudentColumn,
} from './marks-reports.dto.js';
import { renderMarksPdf, renderMarksXlsx, renderStudentPdf } from './marks-report-documents.js';
import { MarksReportAccessService } from './marks-report-access.service.js';
import { CAMP_LABEL, CHEATING_LABEL, NO_FLAGS, SubmissionFlagsService, type CampValue, type CheatingValue } from './submission-flags.service.js';
import { OFFICIAL_SITE_URL, emailSiteUrl } from '../email/email-brand.js';

export const MARKS_TEMPLATE_SOURCE = 'MARKS_TEMPLATE';

export const COLUMN_LABEL: Record<StudentColumn, string> = {
  fullName: 'Student', firstName: 'First name', lastName: 'Last name', gender: 'Gender', username: 'Username', paperCode: 'Paper code',
  schoolName: 'School', schoolCode: 'School code', district: 'District', province: 'Province', sector: 'Sector',
  schoolLocation: 'School location', programme: 'Programme', level: 'Olympiad level', grade: 'Level', test: 'Test',
  submittedAt: 'Submitted', markingProgress: 'Marking progress',
};

const LEVEL_LABEL: Record<string, string> = { JUNIOR: 'Junior', MIDDLE: 'Middle', SENIOR: 'Senior', ALL: 'All levels' };
const levelText = (v: string | null | undefined) => (v ? LEVEL_LABEL[v] ?? v.charAt(0) + v.slice(1).toLowerCase() : null);
const GENDER_LABEL: Record<string, string> = { FEMALE: 'Female', MALE: 'Male' };
const gradeText = (v: string | null | undefined) => (v ? v.replace(/_/g, ' ') : null);

export interface Proposal { marks: number | null; by: string | null; status: string }
export interface QuestionDetail {
  order: number;
  first: Proposal | null;
  second: Proposal | null;
  headCoach: { marks: number; by: string | null; how: string } | null;
  final: number | null;
}
export interface ReportRow {
  submissionId: string;
  paperCode: string;
  testId: string;
  studentId: string;
  info: Record<string, string | null>;
  cells: Array<{ state: QuestionState; stateLabel: string; approved: number | null; text: string }>;
  total: number | null;
  totalText: string;
  progress: PaperProgress;
  progressLabel: string;
  details?: QuestionDetail[];
  /** Owner 2026-11-30: the two staff decisions (the note only when the report asks for it). */
  flags: {
    suspectedCheating: CheatingValue; cheatingLabel: string; cheatingNote?: string | null; cheatingBy: string | null; cheatingAt: string | null;
    comingToCamp: CampValue; campLabel: string; campBy: string | null; campAt: string | null;
  };
  /** The page that opens this paper in the LMS (signed-in staff only; the link itself grants nothing). */
  paperUrl: string;
  /** Internal: every student value, for the conditions (removed before the report is returned). */
  _all?: Record<string, string | null>;
}

/** The columns after the total, in the owner's order (§13): Suspected to Cheat, [its note], Coming to Camp, Submitted Paper. */
export const TAIL_LABEL = { suspectedCheating: 'Suspected to Cheat', cheatingNote: 'Suspected cheating note', comingToCamp: 'Coming to Camp', submittedPaper: 'Submitted Paper' } as const;
export type TailColumn = keyof typeof TAIL_LABEL;

/** Does a report row meet one condition (owner 2026-11-30)? Text compares ignore case; numbers need a mark. */
export function meets(r: Pick<ReportRow, 'cells' | 'total' | 'flags'> & { _all?: Record<string, string | null> }, c: MarksReportConditionDto): boolean {
  const q = /^q(\d+)$/i.exec(c.field);
  let num: number | null | undefined;
  let text: string | null;
  if (c.field === 'total') { num = r.total; text = r.total === null ? DASH : String(r.total); }
  else if (q) { const cell = r.cells[Number(q[1]) - 1]; num = cell ? cell.approved : null; text = cell ? cell.text : null; }
  else if (c.field === 'suspectedCheating') text = r.flags.cheatingLabel;
  else if (c.field === 'comingToCamp') text = r.flags.campLabel;
  else text = r._all?.[c.field] ?? null;
  if (c.op === 'atLeast' || c.op === 'atMost') {
    const want = Number(c.value);
    const have = num ?? (text !== null && text !== DASH && text !== '' ? Number(text) : NaN);
    if (!Number.isFinite(want) || have === null || !Number.isFinite(have)) return false;
    return c.op === 'atLeast' ? have >= want : have <= want;
  }
  const t = (text ?? '').toLowerCase(), v = c.value.toLowerCase();
  return c.op === 'is' ? t === v : t.includes(v);
}

const scopeError = () => new AppError(HttpStatus.FORBIDDEN, 'SCOPE_FORBIDDEN', 'You can only report on the programmes you head. Choose one of your programmes.');
const person = (u: { firstName: string; lastName: string; username: string } | null | undefined) =>
  (u ? `${u.firstName} ${u.lastName}`.trim() || u.username : null);

@Injectable()
export class MarksReportsService {
  constructor(
    private readonly prisma: PrismaService, private readonly access: AccessService, private readonly audit: AuditService,
    private readonly flags: SubmissionFlagsService, private readonly config: ConfigService,
    private readonly coachAccess: MarksReportAccessService,
  ) {}

  /** Where a paper opens: the reporter's own portal's marks report, which shows the paper (Administrators /admin, Head Coaches /mentor). */
  private paperUrl(user: AuthUser, programmeId: string, testId: string, submissionId: string): string {
    const site = (emailSiteUrl(this.config.get<string>('APP_URL')) ?? OFFICIAL_SITE_URL).replace(/\/+$/, '');
    const q = new URLSearchParams({ programme: programmeId, test: testId, paper: submissionId });
    return `${site}/${isAdmin(user) ? 'admin' : 'mentor'}/marks-reports?${q.toString()}`;
  }

  /** The programmes this person may report on: every one (Administrators) or those they head. */
  private async programmeScope(user: AuthUser): Promise<'all' | string[]> {
    if (isAdmin(user)) return 'all';
    // A Coach: only the subjects whose report their Head Coach (or an Administrator) gave them (owner 2026-11-30).
    if (isCoach(user)) return this.coachAccess.grantedProgrammes(user);
    return this.access.headedProgrammes(user);
  }

  private async assertProgramme(programmeId: string, user: AuthUser) {
    const scope = await this.programmeScope(user);
    if (scope !== 'all' && !scope.includes(programmeId)) throw scopeError();
    const d = await this.prisma.discipline.findUnique({ where: { id: programmeId }, select: { id: true, code: true, name: true } });
    if (!d) throw new AppError(HttpStatus.NOT_FOUND, 'PROGRAMME_NOT_FOUND', 'This programme does not exist. Choose another one.');
    return d;
  }

  /** GET /admin/marks-reports/options: the programmes; with one programme, its tests, levels, schools, districts, columns and templates. */
  async options(programmeId: string | undefined, user: AuthUser) {
    const scope = await this.programmeScope(user);
    const programmes = await this.prisma.discipline.findMany({
      where: { ...(scope !== 'all' && { id: { in: scope } }), tests: { some: {} } },
      select: { id: true, code: true, name: true }, orderBy: { name: 'asc' },
    });
    const columns = OFFERED_COLUMNS.map((key) => ({ key, label: COLUMN_LABEL[key] }));
    if (!programmeId) return { programmes, columns, defaultColumns: DEFAULT_COLUMNS };
    const programme = await this.assertProgramme(programmeId, user);
    const tests = await this.prisma.test.findMany({
      where: { disciplineId: programmeId },
      select: {
        id: true, title: true, division: true, markingMode: true, status: true, opensAt: true, closesAt: true, maxMarks: true,
        questions: { select: { order: true, maxMarks: true }, orderBy: { order: 'asc' } },
        _count: { select: { submissions: { where: { versionCount: { gt: 0 }, student: NOT_ARCHIVED } } } },
      },
      orderBy: [{ closesAt: 'desc' }, { title: 'asc' }],
    });
    const subs = await this.prisma.testSubmission.findMany({
      where: { test: { disciplineId: programmeId }, versionCount: { gt: 0 }, student: NOT_ARCHIVED },
      select: { level: true, student: { select: { id: true, firstName: true, lastName: true, username: true, school: { select: { id: true, name: true, code: true, district: true } } } } },
    });
    const schools = new Map<string, { id: string; name: string; code: string | null; district: string | null }>();
    const students = new Map<string, { id: string; name: string }>();
    const levels = new Set<string>();
    for (const s of subs) {
      if (s.level) levels.add(s.level);
      if (s.student.school) schools.set(s.student.school.id, s.student.school);
      students.set(s.student.id, { id: s.student.id, name: person(s.student) ?? s.student.username });
    }
    return {
      programmes, columns, defaultColumns: DEFAULT_COLUMNS, programme,
      tests: tests.map((t) => ({
        id: t.id, title: t.title, level: t.division, levelLabel: levelText(t.division), markingMode: t.markingMode, status: t.status,
        opensAt: t.opensAt, closesAt: t.closesAt, maxMarks: t.maxMarks, submitted: t._count.submissions,
        questions: t.questions.map((q) => ({ order: q.order, maxMarks: q.maxMarks })),
      })),
      levels: [...levels].sort().map((v) => ({ value: v, label: levelText(v) })),
      grades: GRADES.map((g) => ({ value: g, label: g })),
      schools: [...schools.values()].sort((a, b) => a.name.localeCompare(b.name)),
      districts: [...new Set([...schools.values()].map((s) => s.district).filter((x): x is string => !!x))].sort(),
      students: [...students.values()].sort((a, b) => a.name.localeCompare(b.name)),
      templates: await this.templates(programmeId, user),
    };
  }

  /** The whole report (all rows) — the one computation behind the preview and both documents. */
  async build(dto: MarksReportRequestDto, user: AuthUser, opts: { submissionId?: string } = {}) {
    const programme = await this.assertProgramme(dto.programmeId, user);
    const testIds = [...new Set(dto.testIds)];
    const tests = await this.prisma.test.findMany({
      where: { id: { in: testIds } },
      select: {
        id: true, title: true, division: true, markingMode: true, opensAt: true, closesAt: true, maxMarks: true, disciplineId: true,
        questions: { select: { id: true, order: true, maxMarks: true, prompt: true }, orderBy: { order: 'asc' } },
      },
    });
    if (tests.length !== testIds.length || tests.some((t) => t.disciplineId !== programme.id)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'TEST_NOT_IN_PROGRAMME', `Every chosen test must be a ${programme.name} test. Choose tests of this programme only.`);
    }
    // A group of tests is reported together only when their questions line up (same number and the same maxima).
    const shape = (t: (typeof tests)[number]) => t.questions.map((q) => `${q.order}:${q.maxMarks}`).join(',');
    if (new Set(tests.map(shape)).size > 1) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'INCOMPATIBLE_TESTS', 'These tests have different questions or maximum marks, so they cannot share one report. Choose tests with the same questions, or report on each test separately.');
    }
    const questions = (tests[0]?.questions ?? []).map((q) => ({ order: q.order, maxMarks: q.maxMarks, prompt: q.prompt }));
    const f = dto.filters ?? {};
    const subs = await this.prisma.testSubmission.findMany({
      where: {
        testId: { in: testIds }, versionCount: { gt: 0 },
        ...(opts.submissionId && { id: opts.submissionId }),
        ...(f.level && { level: f.level }),
        ...(f.studentId && { studentId: f.studentId }),
        ...(f.submissionStatus && { status: f.submissionStatus }),
        // Never an archived account (owner 2026-12-23).
        student: {
          ...NOT_ARCHIVED,
          ...((f.schoolId || f.district || f.grade) && {
            ...(f.grade && { gradeLevel: f.grade }),
            ...((f.schoolId || f.district) && { school: { ...(f.schoolId && { id: f.schoolId }), ...(f.district && { district: f.district }) } }),
          }),
        },
      },
      select: {
        id: true, publicCode: true, testId: true, status: true, level: true, lastSubmittedAt: true, finalMarkingId: true,
        student: { select: { id: true, firstName: true, lastName: true, username: true, gender: true, gradeLevel: true, school: { select: { name: true, code: true, district: true, province: true, sector: true, location: true } } } },
        finalMarking: { select: { status: true, totalMarks: true, scores: { select: { questionId: true, marks: true } } } },
      },
    });
    if (opts.submissionId && subs.length === 0) throw new AppError(HttpStatus.NOT_FOUND, 'SUBMISSION_NOT_FOUND', 'This student did not submit the chosen test. Choose another student.');
    const ids = subs.map((s) => s.id);
    const testById = new Map(tests.map((t) => [t.id, t]));

    // Question-level marking: FIRST tasks (state, decision), their assessments and the SECOND tasks of the current cycle.
    const tasks = ids.length ? await this.prisma.testQuestionTask.findMany({
      where: { submissionId: { in: ids } },
      select: {
        id: true, submissionId: true, questionId: true, round: true, cycle: true, currentCycle: true, firstTaskId: true, status: true, createdAt: true,
        decisions: { where: { supersededAt: null }, select: { marks: true, source: true, decidedBy: { select: { firstName: true, lastName: true, username: true } } } },
        assessments: {
          where: { status: { in: ['SUBMITTED', 'APPROVED', 'RETURNED', 'SUPERSEDED'] } }, orderBy: { updatedAt: 'desc' }, take: 1,
          select: { status: true, marks: true, marker: { select: { firstName: true, lastName: true, username: true } }, versions: { orderBy: { version: 'desc' }, take: 1, select: { marks: true } } },
        },
      },
    }) : [];
    // Paper-level marking: each paper's latest marking of each kind (proposals) with its per-question scores.
    const markings = ids.length ? await this.prisma.testMarking.findMany({
      where: { submissionId: { in: ids }, kind: { in: ['FIRST', 'SECOND', 'ADJUSTMENT'] } },
      orderBy: { createdAt: 'asc' },
      select: { submissionId: true, kind: true, status: true, marker: { select: { firstName: true, lastName: true, username: true } }, scores: { select: { questionId: true, marks: true } } },
    }) : [];
    const flagsOf = await this.flags.flagsFor(ids);
    const o = dto.options ?? {};
    const firstOf = new Map<string, (typeof tasks)[number]>();
    for (const t of tasks) if (t.round === 'FIRST') {
      const k = `${t.submissionId}:${t.questionId}`;
      const prev = firstOf.get(k);
      if (!prev || prev.createdAt < t.createdAt) firstOf.set(k, t);
    }
    const secondOf = new Map<string, (typeof tasks)[number]>();
    for (const t of tasks) if (t.round === 'SECOND' && t.firstTaskId) {
      const first = tasks.find((x) => x.id === t.firstTaskId);
      if (first && t.cycle === first.currentCycle) secondOf.set(t.firstTaskId, t);
    }
    const latestMarking = new Map<string, (typeof markings)[number]>();
    for (const m of markings) latestMarking.set(`${m.submissionId}:${m.kind}`, m);

    const proposal = (t: (typeof tasks)[number] | undefined): Proposal | null => {
      const a = t?.assessments[0];
      if (!a) return null;
      return { marks: toMarks(a.versions[0]?.marks ?? a.marks), by: person(a.marker), status: a.status };
    };
    const howOf: Record<string, string> = { APPROVED_AS_MARKED: 'Approved as marked', FIRST: 'Chose the first marking', SECOND: 'Chose the second marking', ADJUSTED: 'Adjusted' };

    const columns = (dto.columns?.length ? dto.columns : DEFAULT_COLUMNS).filter((c, i, a) => STUDENT_COLUMNS.includes(c) && !HIDDEN_COLUMNS.includes(c) && a.indexOf(c) === i);
    const rows: ReportRow[] = [];
    for (const s of subs) {
      const test = testById.get(s.testId)!;
      const finalApproved = s.finalMarking && (s.finalMarking.status === 'APPROVED') && ['APPROVED', 'PUBLISHED'].includes(s.status);
      const cells: QuestionCell[] = [];
      const details: QuestionDetail[] = [];
      for (const q of test.questions) {
        if (test.markingMode === 'QUESTION') {
          const first = firstOf.get(`${s.id}:${q.id}`);
          const state = questionTaskState(first?.status);
          const decision = first?.decisions[0];
          const approved = state === 'APPROVED' && decision ? toMarks(decision.marks) : null;
          cells.push({ state: approved === null && state === 'APPROVED' ? 'SUBMITTED_FOR_REVIEW' : state, approved });
          details.push({
            order: q.order, first: proposal(first), second: proposal(first ? secondOf.get(first.id) : undefined),
            headCoach: decision ? { marks: toMarks(decision.marks) ?? 0, by: person(decision.decidedBy), how: howOf[decision.source] ?? decision.source } : null,
            final: approved,
          });
        } else {
          const state = paperState(s.status);
          const score = finalApproved ? s.finalMarking!.scores.find((x) => x.questionId === q.id) : undefined;
          const approved = state === 'APPROVED' && score ? toMarks(score.marks) : null;
          cells.push({ state: state === 'APPROVED' && approved === null ? 'SUBMITTED_FOR_REVIEW' : state, approved });
          const fromMarking = (kind: string): Proposal | null => {
            const m = latestMarking.get(`${s.id}:${kind}`);
            if (!m) return null;
            return { marks: toMarks(m.scores.find((x) => x.questionId === q.id)?.marks ?? null), by: person(m.marker), status: m.status };
          };
          const adj = fromMarking('ADJUSTMENT');
          details.push({
            order: q.order, first: fromMarking('FIRST'), second: fromMarking('SECOND'),
            headCoach: adj && adj.marks !== null ? { marks: adj.marks, by: adj.by, how: 'Adjusted' } : null,
            final: approved,
          });
        }
      }
      // The official total: in paper marking the approved final marking's own total (the results system's figure); in
      // question marking the sum of the approved decisions — present only when every question is approved.
      let total = officialTotal(cells);
      if (test.markingMode === 'PAPER' && total !== null && finalApproved) total = toMarks(s.finalMarking!.totalMarks) ?? total;
      const progress = paperProgress(cells);
      const school = s.student.school;
      const info: Record<string, string | null> = {
        fullName: person(s.student), firstName: s.student.firstName || null, lastName: s.student.lastName || null, gender: GENDER_LABEL[s.student.gender ?? ''] ?? null, username: s.student.username,
        paperCode: s.publicCode, schoolName: school?.name ?? null, schoolCode: school?.code ?? null, district: school?.district ?? null,
        province: school?.province ?? null, sector: school?.sector ?? null, schoolLocation: school?.location || null, programme: programme.name,
        level: levelText(s.level), grade: gradeText(s.student.gradeLevel), test: test.title,
        submittedAt: s.lastSubmittedAt ? s.lastSubmittedAt.toISOString() : null, markingProgress: PROGRESS_LABEL[progress],
      };
      rows.push({
        submissionId: s.id, paperCode: s.publicCode, testId: s.testId, studentId: s.student.id,
        info: Object.fromEntries(columns.map((c) => [c, info[c]])),
        _all: info,
        cells: cells.map((c) => ({ state: c.state, stateLabel: STATE_LABEL[c.state], approved: c.approved, text: markText(c.approved) })),
        total, totalText: markText(total), progress, progressLabel: PROGRESS_LABEL[progress],
        ...(dto.options?.showDetails && { details }),
        flags: (() => {
          const fl = flagsOf.get(s.id) ?? NO_FLAGS;
          return {
            suspectedCheating: fl.suspectedCheating, cheatingLabel: CHEATING_LABEL[fl.suspectedCheating], cheatingBy: fl.cheatingBy, cheatingAt: fl.cheatingAt,
            ...(o.showCheatingNote && { cheatingNote: fl.cheatingNote }),
            comingToCamp: fl.comingToCamp, campLabel: CAMP_LABEL[fl.comingToCamp], campBy: fl.campBy, campAt: fl.campAt,
          };
        })(),
        paperUrl: this.paperUrl(user, programme.id, s.testId, s.id),
      });
      (rows.at(-1) as ReportRow & { _sort: string; _school: string; _level: string })._sort = `${s.student.lastName} ${s.student.firstName} ${s.publicCode}`.toLowerCase();
      (rows.at(-1) as ReportRow & { _school: string })._school = school?.name ?? DASH;
      (rows.at(-1) as ReportRow & { _level: string })._level = gradeText(s.student.gradeLevel) ?? DASH;
    }
    const filtered = rows
      .filter((r) => !f.markingProgress || r.progress === f.markingProgress)
      .filter((r) => !f.suspectedCheating || r.flags.suspectedCheating === f.suspectedCheating)
      .filter((r) => !f.comingToCamp || r.flags.comingToCamp === f.comingToCamp)
      .filter((r) => (f.conditions ?? []).every((c) => meets(r, c)))
      .sort((a, b) => (a as ReportRow & { _sort: string })._sort.localeCompare((b as ReportRow & { _sort: string })._sort));

    const cellsOf = (i: number): QuestionCell[] => filtered.map((r) => ({ state: r.cells[i].state, approved: r.cells[i].approved }));
    const analysis: QuestionAnalysis[] = questions.map((q, i) => ({ ...analyseQuestion(q, cellsOf(i)), prompt: q.prompt.length > 120 ? `${q.prompt.slice(0, 117)}…` : q.prompt }));
    const maxTotal = questions.reduce((s, q) => s + q.maxMarks, 0);
    const complete = filtered.filter((r) => r.total !== null);
    const distribution = BANDS.map((b) => ({ band: b, students: complete.filter((r) => totalBand(r.total!, maxTotal) === b).length }));
    const summary = {
      submitted: filtered.length,
      schools: new Set(filtered.map((r) => (r as ReportRow & { _school: string })._school)).size,
      fullyMarked: complete.length,
      awaiting: filtered.length - complete.length,
      suspectedCheating: (['YES', 'NO', 'NOT_ASSESSED'] as const).map((v) => ({ value: v, label: CHEATING_LABEL[v], students: filtered.filter((r) => r.flags.suspectedCheating === v).length })),
      comingToCamp: (['YES', 'NO', 'NOT_DECIDED'] as const).map((v) => ({ value: v, label: CAMP_LABEL[v], students: filtered.filter((r) => r.flags.comingToCamp === v).length })),
      maxTotal,
      distribution,
      bySchool: summariseBy(filtered, (r) => (r as ReportRow & { _school: string })._school, (r) => r.total),
      byLevel: summariseBy(filtered, (r) => (r as ReportRow & { _level: string })._level, (r) => r.total),
      population: ANALYSIS_POPULATION,
    };
    for (const r of rows) delete (r as Partial<ReportRow>)._all;
    for (const r of filtered) { delete (r as Partial<ReportRow & { _sort: string; _school: string; _level: string }>)._sort; delete (r as Partial<{ _school: string }>)._school; delete (r as Partial<{ _level: string }>)._level; }
    const periodFrom = new Date(Math.min(...tests.map((t) => t.opensAt.getTime())));
    const periodTo = new Date(Math.max(...tests.map((t) => t.closesAt.getTime())));
    return {
      header: {
        programme: { id: programme.id, code: programme.code, name: programme.name },
        tests: tests.map((t) => ({ id: t.id, title: t.title, level: levelText(t.division), markingMode: t.markingMode, opensAt: t.opensAt, closesAt: t.closesAt })),
        period: { from: periodFrom, to: periodTo },
        filters: f,
      },
      columns: columns.map((key) => ({ key, label: COLUMN_LABEL[key] })),
      // After the total, in this order; each can be switched off (the note is off unless asked for).
      tail: ([
        ...(o.showCheating !== false ? ['suspectedCheating'] : []), ...(o.showCheatingNote ? ['cheatingNote'] : []),
        ...(o.showCamp !== false ? ['comingToCamp'] : []), ...(o.showPaper !== false ? ['submittedPaper'] : []),
      ] as TailColumn[]).map((key) => ({ key, label: TAIL_LABEL[key] })),
      questions: questions.map((q) => ({ order: q.order, maxMarks: q.maxMarks, label: `Q${q.order} (${q.maxMarks})` })),
      rows: filtered,
      analysis,
      summary,
    };
  }

  /** POST /admin/marks-reports/report: the preview — the same computation, one page of rows. */
  async report(dto: MarksReportRequestDto, user: AuthUser) {
    const r = await this.build(dto, user);
    const limit = dto.limit ?? 50;
    const page = dto.page ?? 1;
    const total = r.rows.length;
    return { ...r, rows: r.rows.slice((page - 1) * limit, page * limit), meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  /** POST /admin/marks-reports/export: Excel (3 sheets + summary) or PDF; one student's report with submissionId. Audited. */
  async export(dto: MarksReportExportDto, user: AuthUser, res: Response) {
    const b = await this.build({ ...dto, options: { ...dto.options, showDetails: true } }, user, { submissionId: dto.submissionId });
    const shown = b.tail.map((t) => t.key);
    const me = await this.prisma.user.findUnique({ where: { id: user.id }, select: { firstName: true, lastName: true, username: true } });
    const by = person(me) ?? user.username;
    const at = new Date();
    await this.audit.log({
      actorId: user.id, actorRole: user.role, action: 'REPORT_EXPORTED', entity: 'MarksReport', entityId: dto.programmeId,
      metadata: { kind: dto.submissionId ? 'student' : 'test', format: dto.format, programme: b.header.programme.name, tests: dto.testIds, rows: b.rows.length, columnsAfterTotal: shown },
    });
    const name = dto.submissionId ? b.rows[0]?.paperCode ?? 'student' : 'marks-report';
    const base = `${b.header.programme.name}-${name}-${at.toISOString().slice(0, 10)}`.replace(/[^A-Za-z0-9_-]+/g, '-').toLowerCase();
    res.setHeader('Cache-Control', 'private, no-store');
    if (dto.format === 'pdf') {
      const buffer = dto.submissionId ? await renderStudentPdf(b, by, at) : await renderMarksPdf(b, by, at);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
      res.send(buffer);
      return;
    }
    const buffer = await renderMarksXlsx(b, by, at, { showStatus: dto.options?.showStatus });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    res.send(buffer);
  }

  // ── Saved layouts (templates) ──────────────────────────────────────────────────────────────────────────────────────

  private templateView(t: { id: string; name: string; description: string | null; columns: unknown; filters: unknown; createdById: string | null; updatedAt: Date; createdBy: { firstName: string; lastName: string; username: string } | null }, user: AuthUser) {
    const f = (t.filters ?? {}) as { programmeId?: string; options?: Record<string, unknown> };
    return {
      id: t.id, name: t.name, description: t.description, programmeId: f.programmeId ?? null,
      columns: Array.isArray(t.columns) ? t.columns : [], options: f.options ?? {},
      createdBy: person(t.createdBy), updatedAt: t.updatedAt, canEdit: isAdmin(user) || t.createdById === user.id,
    };
  }

  async templates(programmeId: string, user: AuthUser) {
    await this.assertProgramme(programmeId, user);
    const rows = await this.prisma.customReport.findMany({
      where: { source: MARKS_TEMPLATE_SOURCE, deletedAt: null, filters: { path: ['programmeId'], equals: programmeId } },
      select: { id: true, name: true, description: true, columns: true, filters: true, createdById: true, updatedAt: true, createdBy: { select: { firstName: true, lastName: true, username: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map((t) => this.templateView(t, user));
  }

  async createTemplate(dto: MarksReportTemplateDto, user: AuthUser) {
    await this.assertProgramme(dto.programmeId, user);
    const t = await this.prisma.customReport.create({
      data: {
        name: dto.name, description: dto.description || null, source: MARKS_TEMPLATE_SOURCE,
        columns: [...new Set(dto.columns)], filters: { programmeId: dto.programmeId, options: { ...(dto.options ?? {}) } } as Prisma.InputJsonObject, sort: [],
        createdById: user.id, updatedById: user.id,
      },
      select: { id: true, name: true, description: true, columns: true, filters: true, createdById: true, updatedAt: true, createdBy: { select: { firstName: true, lastName: true, username: true } } },
    });
    return this.templateView(t, user);
  }

  private async editable(id: string, user: AuthUser) {
    const t = await this.prisma.customReport.findFirst({ where: { id, source: MARKS_TEMPLATE_SOURCE, deletedAt: null }, select: { id: true, createdById: true, filters: true } });
    if (!t) throw new AppError(HttpStatus.NOT_FOUND, 'TEMPLATE_NOT_FOUND', 'This saved layout does not exist (it may have been deleted). Reload the page.');
    const programmeId = ((t.filters ?? {}) as { programmeId?: string }).programmeId;
    if (programmeId) await this.assertProgramme(programmeId, user);
    if (!isAdmin(user) && t.createdById !== user.id) throw new AppError(HttpStatus.FORBIDDEN, 'TEMPLATE_NOT_YOURS', 'Only the person who saved this layout, or an Administrator, can change it. Duplicate it to make your own version.');
    return t;
  }

  async updateTemplate(id: string, dto: MarksReportTemplateDto, user: AuthUser) {
    const t = await this.editable(id, user);
    const programmeId = ((t.filters ?? {}) as { programmeId?: string }).programmeId;
    if (programmeId !== dto.programmeId) throw new AppError(HttpStatus.BAD_REQUEST, 'PROGRAMME_CHANGED', 'A saved layout stays with its programme. Duplicate it for another programme instead.');
    const u = await this.prisma.customReport.update({
      where: { id },
      data: { name: dto.name, description: dto.description || null, columns: [...new Set(dto.columns)], filters: { programmeId: dto.programmeId, options: { ...(dto.options ?? {}) } } as Prisma.InputJsonObject, updatedById: user.id },
      select: { id: true, name: true, description: true, columns: true, filters: true, createdById: true, updatedAt: true, createdBy: { select: { firstName: true, lastName: true, username: true } } },
    });
    return this.templateView(u, user);
  }

  async deleteTemplate(id: string, user: AuthUser) {
    await this.editable(id, user);
    await this.prisma.customReport.update({ where: { id }, data: { deletedAt: new Date(), updatedById: user.id } });
    return { deleted: true };
  }
}
