import { describe, it, expect } from 'vitest';
import { fitCycle, homeMinutesPerWeek, type BankActivity } from './cycle-fit.js';

const bank: BankActivity[] = [
  { id: 'a', kind: 'home', level: 1, estimatedMinutes: 10 },
  { id: 'b', kind: 'home', level: 2, estimatedMinutes: 15 },
  { id: 'c', kind: 'home', level: 3, estimatedMinutes: 20 },
  { id: 'out', kind: 'local', level: 4, estimatedMinutes: 45 },
];

describe('fitCycle', () => {
  it('keeps a selection already inside the bounds', () => {
    const sel = [{ activityId: 'a', timesPerWeek: 3 }];
    expect(fitCycle(sel, bank, { min: 25, max: 40 })).toEqual(sel);
  });

  it('drops activities from other goals and duplicates', () => {
    const fitted = fitCycle(
      [{ activityId: 'zzz', timesPerWeek: 3 }, { activityId: 'a', timesPerWeek: 3 }, { activityId: 'a', timesPerWeek: 2 }],
      bank,
      { min: 25, max: 40 },
    );
    expect(fitted).toEqual([{ activityId: 'a', timesPerWeek: 3 }]);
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
    expect(homeMinutesPerWeek(fitted, bank)).toBe(30);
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
