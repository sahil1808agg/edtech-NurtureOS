import { describe, it, expect } from 'vitest';
import { buildCycleOutcome, sessionTotals } from './cycle-outcome.js';

const bank = [
  { id: 'a', title: 'Shared reading', status: 'active' as const },
  { id: 'b', title: 'Read a page alone', status: 'active' as const },
  { id: 'c', title: 'Bath-time bubbles', status: 'removed' as const },
];

describe('buildCycleOutcome', () => {
  it('counts scheduled, done and skipped sessions per activity', () => {
    const outcome = buildCycleOutcome({
      cycleActivityIds: ['a', 'b'],
      bank,
      days: [
        { goalActivityId: 'a', status: 'done' },
        { goalActivityId: 'a', status: 'done' },
        { goalActivityId: 'a', status: 'skipped' },
        { goalActivityId: 'b', status: 'todo' },
        { goalActivityId: 'b', status: 'done' },
      ],
      checkpointAnswer: 'partly',
    });
    expect(outcome.activities).toEqual([
      { goalActivityId: 'a', title: 'Shared reading', scheduled: 3, done: 2, skipped: 1 },
      { goalActivityId: 'b', title: 'Read a page alone', scheduled: 2, done: 1, skipped: 0 },
    ]);
    expect(outcome.checkpointAnswer).toBe('Partly');
    expect(sessionTotals(outcome)).toEqual({ done: 3, scheduled: 5 });
  });

  it('lists an activity the parent removed mid-cycle, with the days it had', () => {
    const outcome = buildCycleOutcome({
      cycleActivityIds: ['a'],
      bank,
      days: [{ goalActivityId: 'c', status: 'skipped' }, { goalActivityId: 'a', status: 'done' }],
      checkpointAnswer: null,
    });
    expect(outcome.removedActivityIds).toEqual(['c']);
    expect(outcome.activities.map(a => a.goalActivityId)).toEqual(['a', 'c']);
    expect(outcome.checkpointAnswer).toBeNull();
  });

  it('keeps an activity that was never scheduled, at zero', () => {
    const outcome = buildCycleOutcome({ cycleActivityIds: ['a'], bank, days: [], checkpointAnswer: 'yes' });
    expect(outcome.activities).toEqual([{ goalActivityId: 'a', title: 'Shared reading', scheduled: 0, done: 0, skipped: 0 }]);
  });
});
