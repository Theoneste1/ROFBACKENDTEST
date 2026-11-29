import { describe, expect, it } from 'vitest';
import {
  DASH, analyseQuestion, markText, officialTotal, paperProgress, paperState, questionTaskState, summariseBy, totalBand, type QuestionCell,
} from './marks-report.js';

const A = (m: number): QuestionCell => ({ state: 'APPROVED', approved: m });
const P = (state: QuestionCell['state']): QuestionCell => ({ state, approved: null });

describe('programme marks report — display and calculation rules (owner 2026-11-29)', () => {
  it('an unmarked question shows "—"; a genuine zero shows 0; decimals print without trailing zeros', () => {
    expect(markText(null)).toBe(DASH);
    expect(markText(undefined)).toBe(DASH);
    expect(markText(0)).toBe('0');
    expect(markText(7.5)).toBe('7.5');
    expect(markText(7.25)).toBe('7.25');
  });

  it('the official total appears only when EVERY question is approved, and adds exactly', () => {
    expect(officialTotal([A(8), A(7), A(9), A(6)])).toBe(30);
    expect(officialTotal([A(0.1), A(0.2)])).toBe(0.3);
    expect(officialTotal([A(0), A(0)])).toBe(0);                          // all approved zeros: a real total of 0
    expect(officialTotal([A(8), P('AWAITING_MARKING'), A(5)])).toBeNull(); // one unmarked: no total
    expect(officialTotal([A(8), P('SUBMITTED_FOR_REVIEW')])).toBeNull();  // awaiting the Head Coach: no total
    expect(officialTotal([A(8), P('RETURNED')])).toBeNull();
    expect(officialTotal([])).toBeNull();
  });

  it('a proposed mark is never treated as approved (state APPROVED with no mark gives no total)', () => {
    expect(officialTotal([{ state: 'APPROVED', approved: null }, A(3)])).toBeNull();
  });

  it('task and paper states map to the report states', () => {
    expect(questionTaskState(undefined)).toBe('NOT_ASSIGNED');
    expect(questionTaskState('NOT_STARTED')).toBe('AWAITING_MARKING');
    expect(questionTaskState('IN_PROGRESS')).toBe('IN_PROGRESS');
    expect(questionTaskState('UNDER_REVIEW')).toBe('SUBMITTED_FOR_REVIEW');
    expect(questionTaskState('AWAITING_SECOND')).toBe('SUBMITTED_FOR_REVIEW');
    expect(questionTaskState('RETURNED')).toBe('RETURNED');
    expect(questionTaskState('APPROVED')).toBe('APPROVED');
    expect(paperState('SUBMITTED')).toBe('NOT_ASSIGNED');
    expect(paperState('ASSIGNED')).toBe('AWAITING_MARKING');
    expect(paperState('MARKED')).toBe('SUBMITTED_FOR_REVIEW');
    expect(paperState('PUBLISHED')).toBe('APPROVED');
  });

  it('paper progress: complete / in progress / not started', () => {
    expect(paperProgress([A(1), A(0)])).toBe('COMPLETE');
    expect(paperProgress([A(1), P('AWAITING_MARKING')])).toBe('IN_PROGRESS');
    expect(paperProgress([P('NOT_ASSIGNED'), P('AWAITING_MARKING')])).toBe('NOT_STARTED');
  });

  it('question analysis uses approved marks only; percentages are of the approved', () => {
    const a = analyseQuestion({ order: 1, prompt: 'Q', maxMarks: 10 }, [A(10), A(0), A(5), P('AWAITING_MARKING'), P('SUBMITTED_FOR_REVIEW')]);
    expect(a).toMatchObject({ submitted: 5, approved: 3, awaiting: 2, average: 5, highest: 10, lowest: 0, zeroCount: 1, fullCount: 1 });
    expect(a.zeroPercent).toBeCloseTo(33.33, 2);
    expect(a.fullPercent).toBeCloseTo(33.33, 2);
    const none = analyseQuestion({ order: 2, prompt: 'Q', maxMarks: 10 }, [P('AWAITING_MARKING')]);
    expect(none).toMatchObject({ approved: 0, average: null, highest: null, lowest: null, zeroPercent: null });
  });

  it('summaries count fully marked students and average only official totals', () => {
    const rows = [{ s: 'A', t: 30 }, { s: 'A', t: null }, { s: 'B', t: 20 }];
    expect(summariseBy(rows, (r) => r.s, (r) => r.t)).toEqual([
      { group: 'A', students: 2, fullyMarked: 1, averageTotal: 30 },
      { group: 'B', students: 1, fullyMarked: 1, averageTotal: 20 },
    ]);
    expect(totalBand(30, 40)).toBe('75–100%');
    expect(totalBand(5, 40)).toBe('0–24%');
  });
});
