import { describe, it, expect } from 'vitest';
import { fitCycle, homeMinutesPerWeek, balanceOutings, type BankActivity } from './cycle-fit.js';

const bank: BankActivity[] = [
  { id: 'a', kind: 'home', level: 1, estimatedMinutes: 10 },
  { id: 'b', kind: 'home', level: 2, estimatedMinutes: 15 },
  { id: 'c', kind: 'home', level: 3, estimatedMinutes: 20 },
  { id: 'out', kind: 'local', level: 4, estimatedMinutes: 45 },
];

describe('fitCycle', () => {
  it('keeps a selection already inside the bounds', () => {
    const sel = [{ activityId: 'a', timesPerWeek: 2 }, { activityId: 'b', timesPerWeek: 1 }];
    expect(fitCycle(sel, bank, { min: 25, max: 40 })).toEqual(sel);
  });

  it('drops activities from other goals and duplicates', () => {
    const fitted = fitCycle(
      [{ activityId: 'zzz', timesPerWeek: 3 }, { activityId: 'a', timesPerWeek: 3 }, { activityId: 'a', timesPerWeek: 2 }],
      bank,
      { min: 25, max: 40 },
    );
    // a once each from the input; the repeated a then shares a session with b (variety).
    expect(fitted).toEqual([{ activityId: 'a', timesPerWeek: 2 }, { activityId: 'b', timesPerWeek: 1 }]);
  });

  it('trims repeats, then the costliest activity, when over the max', () => {
    const fitted = fitCycle([{ activityId: 'a', timesPerWeek: 4 }, { activityId: 'c', timesPerWeek: 3 }], bank, { min: 20, max: 30 });
    expect(homeMinutesPerWeek(fitted, bank)).toBeLessThanOrEqual(30);
    expect(fitted.length).toBeGreaterThan(0);
  });

  it('tops up from the bank when under the min, without passing the max', () => {
    const fitted = fitCycle([{ activityId: 'a', timesPerWeek: 1 }], bank, { min: 30, max: 40 });
    const minutes = homeMinutesPerWeek(fitted, bank);
    expect(minutes).toBeGreaterThanOrEqual(30);
    expect(minutes).toBeLessThanOrEqual(40);
  });

  it('keeps an outing at once a week and outside the home minutes', () => {
    const fitted = fitCycle([{ activityId: 'out', timesPerWeek: 3 }, { activityId: 'a', timesPerWeek: 3 }], bank, { min: 25, max: 40 });
    expect(fitted.find(s => s.activityId === 'out')?.timesPerWeek).toBe(1);
    expect(homeMinutesPerWeek(fitted, bank)).toBe(35); // a ×2 + b ×1
  });

  it('adds a home activity when only an outing was chosen', () => {
    const fitted = fitCycle([{ activityId: 'out', timesPerWeek: 1 }], bank, { min: 20, max: 40 });
    expect(fitted.some(s => s.activityId === 'a')).toBe(true);
  });

  it('keeps one activity even when a single session is over the max', () => {
    const fitted = fitCycle([{ activityId: 'c', timesPerWeek: 2 }], bank, { min: 5, max: 10 });
    expect(fitted).toEqual([{ activityId: 'c', timesPerWeek: 1 }]);
  });
});

describe('balanceOutings', () => {
  const withOuting = (id: string): BankActivity[] => [
    { id: `${id}-home`, kind: 'home', level: 1, estimatedMinutes: 10 },
    { id: `${id}-out`, kind: 'local', level: 3, estimatedMinutes: 45 },
  ];
  const homeOnly = (id: string) => [{ activityId: `${id}-home`, timesPerWeek: 3 }];

  it('adds a goal’s outing once a week when the model skipped it', () => {
    const [a] = balanceOutings([{ bank: withOuting('a'), selection: homeOnly('a') }]);
    expect(a).toEqual([{ activityId: 'a-home', timesPerWeek: 3 }, { activityId: 'a-out', timesPerWeek: 1 }]);
  });

  it('caps outings across goals, first goals first', () => {
    const out = balanceOutings(['a', 'b', 'c'].map(id => ({ bank: withOuting(id), selection: homeOnly(id) })));
    expect(out.map(s => s.some(x => x.activityId.endsWith('-out')))).toEqual([true, true, false]);
  });

  it('leaves a goal without an outing as it is', () => {
    const bank: BankActivity[] = [{ id: 'h', kind: 'home', level: 1, estimatedMinutes: 10 }];
    expect(balanceOutings([{ bank, selection: [{ activityId: 'h', timesPerWeek: 2 }] }])).toEqual([[{ activityId: 'h', timesPerWeek: 2 }]]);
  });
});

describe('fitCycle variety', () => {
  it('splits one repeated home activity with the next level', () => {
    const fitted = fitCycle([{ activityId: 'a', timesPerWeek: 3 }], bank, { min: 25, max: 40 });
    expect(fitted).toEqual([{ activityId: 'a', timesPerWeek: 2 }, { activityId: 'b', timesPerWeek: 1 }]);
  });

  it('keeps a single activity when swapping a session would pass the max', () => {
    const fitted = fitCycle([{ activityId: 'a', timesPerWeek: 3 }], bank, { min: 25, max: 30 });
    expect(fitted).toEqual([{ activityId: 'a', timesPerWeek: 3 }]);
  });
});
