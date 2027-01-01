import { CHECKPOINT_ANSWER_LABEL, type CheckpointAnswer, type CycleOutcome } from '../db/goals.js';

/**
 * What a finished cycle came to (docs/specs/09-goals-and-cycles.md, flow 4):
 * per activity in the cycle, how many sessions were scheduled, done and
 * skipped — counted from its days in plan_activity_days — plus the
 * activities the parent removed and their checkpoint answer. Pure: the
 * cycle-end job loads the rows and saves the result with completeCycle.
 */
export function buildCycleOutcome(input: {
  /** The cycle's activities, in its order. */
  cycleActivityIds: string[];
  /** The goal's whole bank, removed activities included — for titles and status. */
  bank: Array<{ id: string; title: string; status: 'active' | 'removed' }>;
  days: Array<{ goalActivityId: string; status: 'todo' | 'done' | 'skipped' }>;
  checkpointAnswer: CheckpointAnswer | null;
}): CycleOutcome {
  const byId = new Map(input.bank.map(a => [a.id, a]));
  const ids = [...new Set([...input.cycleActivityIds, ...input.days.map(d => d.goalActivityId)])];

  const activities = ids.flatMap(id => {
    const a = byId.get(id);
    if (!a) return [];
    const mine = input.days.filter(d => d.goalActivityId === id);
    return [{
      goalActivityId: id,
      title: a.title,
      scheduled: mine.length,
      done: mine.filter(d => d.status === 'done').length,
      skipped: mine.filter(d => d.status === 'skipped').length,
    }];
  });

  return {
    activities,
    removedActivityIds: ids.filter(id => byId.get(id)?.status === 'removed'),
    parentNotes: null,
    checkpointAnswer: input.checkpointAnswer ? CHECKPOINT_ANSWER_LABEL[input.checkpointAnswer] : null,
  };
}

/** Sessions done out of those scheduled, across the whole cycle — for the "8 of 10 sessions done" line. */
export function sessionTotals(outcome: CycleOutcome): { done: number; scheduled: number } {
  return outcome.activities.reduce(
    (t, a) => ({ done: t.done + a.done, scheduled: t.scheduled + a.scheduled }),
    { done: 0, scheduled: 0 },
  );
}
