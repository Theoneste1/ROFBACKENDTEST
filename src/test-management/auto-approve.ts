/**
 * Marks without approval (owner 2026-11-30: "from now on, the Head Coach or Administrator does not have to approve the
 * marks; they are shown automatically"). A coach's submitted FIRST marking is approved in the same transaction:
 *   - question marking: the question is APPROVED_AS_MARKED, decided by the coach who marked it;
 *   - paper marking: the paper is APPROVED with that marking as the final one.
 * Unchanged: a second marking a Head Coach asked for still waits for their choice; Head Coaches and Administrators can
 * still return or adjust a mark; students and teachers see results only once published.
 * MARKS_AUTO_APPROVE=false restores the approval step (on when unset; the e2e setup turns it off for the older suites).
 */
export function marksAutoApproved(): boolean {
  return String(process.env.MARKS_AUTO_APPROVE ?? 'true').trim().toLowerCase() !== 'false';
}
