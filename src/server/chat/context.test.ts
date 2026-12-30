import { describe, it, expect, vi } from 'vitest';

/** The week, progress and child lines in CHILD CONTEXT — what chat answers "Thursday" and "how is she doing" from. */

vi.mock('../../lib/db/clients.js', () => ({ serviceClient: () => ({}) }));

const { progressLine, weekSummary, aboutChild } = await import('./context.js');
type Goal = Parameters<typeof weekSummary>[1][number];

const goal = { id: 'g1', activities: [{ id: 'a1', title: 'Puzzle of the day' }, { id: 'a2', title: 'Feelings chat' }] } as unknown as Goal;

describe('progressLine', () => {
  it('counts only the sessions due by today', () => {
    const days = [
      { cycleId: 'c', goalActivityId: 'a1', day: '2026-12-28', status: 'done' as const },
      { cycleId: 'c', goalActivityId: 'a2', day: '2026-12-29', status: 'skipped' as const },
      { cycleId: 'c', goalActivityId: 'a1', day: '2026-12-30', status: 'todo' as const },
      { cycleId: 'c', goalActivityId: 'a1', day: '2027-01-02', status: 'todo' as const },
    ];
    expect(progressLine(days, '2026-12-30')).toBe(
      'progress so far this cycle: 1 of 3 sessions due by today done, 1 skipped, 1 not marked (4 sessions in the whole cycle)',
    );
  });
});

describe('weekSummary', () => {
  it('lists Monday to Sunday with each day’s activities and their status', () => {
    const days = [
      { cycleId: 'c', goalActivityId: 'a1', day: '2026-12-28', status: 'done' as const },
      { cycleId: 'c', goalActivityId: 'a2', day: '2026-12-31', status: 'todo' as const },
      { cycleId: 'c', goalActivityId: 'a1', day: '2027-01-05', status: 'todo' as const }, // next week
    ];
    const week = weekSummary(days, [goal], '2026-12-30');
    expect(week.split('\n')).toEqual([
      'THIS WEEK (Mon 28 Dec to Sun 3 Jan):',
      '- Mon 28 Dec: Puzzle of the day (done)',
      '- Tue 29 Dec: nothing scheduled',
      '- Wed 30 Dec (today): nothing scheduled',
      '- Thu 31 Dec: Feelings chat',
      '- Fri 1 Jan: nothing scheduled',
      '- Sat 2 Jan: nothing scheduled',
      '- Sun 3 Jan: nothing scheduled',
    ]);
  });

  it('starts the week on Monday when today is Sunday', () => {
    expect(weekSummary([], [goal], '2027-01-03').split('\n')[0]).toBe('THIS WEEK (Mon 28 Dec to Sun 3 Jan):');
  });
});

describe('aboutChild', () => {
  it('gives the date, age, grade and board', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
    expect(aboutChild('Tunu', '2018-04-02', 'Grade 1', 'CBSE', '2026-12-30')).toBe(
      'Today is Wednesday, 30 December 2026. Tunu is 8 years 8 months old, in Grade 1, on the CBSE board.',
    );
    vi.useRealTimers();
  });
});
