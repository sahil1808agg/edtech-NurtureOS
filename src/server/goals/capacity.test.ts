import { describe, it, expect } from 'vitest';
import {
  weeklyCapacity,
  maxActiveGoals,
  goalShareMinutes,
  cycleMinuteBounds,
  fitActiveGoals,
  MAX_ACTIVE_GOALS,
} from './capacity.js';
import type { FindingArea } from '../../lib/finding-areas.js';

describe('weeklyCapacity', () => {
  it('estimates from age when the parent has not set a weekly time', () => {
    expect(weeklyCapacity(60, null)).toEqual({ weeklyMinutes: 115, weekdayMinutes: 15, weekendDayMinutes: 20, source: 'age' });
    expect(weeklyCapacity(74, null).weeklyMinutes).toBe(160);
    expect(weeklyCapacity(110, null).weeklyMinutes).toBe(230);
    expect(weeklyCapacity(170, null).weeklyMinutes).toBe(300);
  });

  it('puts each age band boundary in the older band', () => {
    expect(weeklyCapacity(71, null).weeklyMinutes).toBe(115);
    expect(weeklyCapacity(72, null).weeklyMinutes).toBe(160);
  });

  it('uses the parent setting, split weekday/weekend like the age band', () => {
    const c = weeklyCapacity(74, 80);
    expect(c.source).toBe('parent');
    expect(c.weeklyMinutes).toBe(80);
    expect(c.weekdayMinutes).toBe(10);
    expect(c.weekendDayMinutes).toBe(15);
  });

  it('ignores a zero or negative setting', () => {
    expect(weeklyCapacity(74, 0).source).toBe('age');
  });
});

describe('maxActiveGoals', () => {
  it('fits as many minimum doses as the week allows, capped', () => {
    expect(maxActiveGoals(weeklyCapacity(60, null))).toBe(3); // 115 min
    expect(maxActiveGoals(weeklyCapacity(110, null))).toBe(MAX_ACTIVE_GOALS); // 230 min
    expect(maxActiveGoals(weeklyCapacity(74, 60))).toBe(2);
  });

  it('never drops below one goal', () => {
    expect(maxActiveGoals(weeklyCapacity(74, 15))).toBe(1);
  });
});

describe('cycleMinuteBounds', () => {
  it('is 70–100% of the share', () => {
    expect(cycleMinuteBounds('arts', 50)).toEqual({ min: 35, max: 50 });
  });

  it('never goes below the area minimum dose', () => {
    expect(cycleMinuteBounds('maths', 35)).toEqual({ min: 30, max: 35 });
  });
});

describe('fitActiveGoals', () => {
  const goal = (area: FindingArea, status = 'active') => ({ area, status });

  it('keeps the first goals in order up to the limit and demotes the rest', () => {
    const goals = [goal('maths'), goal('reading_writing'), goal('arts'), goal('communication')];
    const fitted = fitActiveGoals(goals, weeklyCapacity(60, null)); // max 3
    expect(fitted.map(g => g.status)).toEqual(['active', 'active', 'active', 'upcoming']);
  });

  it('drops goals until every active share meets its area minimum', () => {
    // 80 min, max 2 → 40 each is fine for maths (30); 3 would be 26 < 30.
    const goals = [goal('maths'), goal('reading_writing')];
    const fitted = fitActiveGoals(goals, weeklyCapacity(74, 80));
    expect(fitted.map(g => g.status)).toEqual(['active', 'active']);
    expect(goalShareMinutes(weeklyCapacity(74, 80), 2)).toBe(40);

    const tight = fitActiveGoals(goals, weeklyCapacity(74, 50)); // max 1
    expect(tight.map(g => g.status)).toEqual(['active', 'upcoming']);
  });

  it('promotes the first upcoming goal when none is active', () => {
    const fitted = fitActiveGoals([goal('arts', 'upcoming'), goal('maths', 'upcoming')], weeklyCapacity(60, null));
    expect(fitted.map(g => g.status)).toEqual(['active', 'upcoming']);
  });

  it('leaves achieved and retired goals alone', () => {
    const fitted = fitActiveGoals([goal('arts', 'achieved'), goal('maths'), goal('arts', 'retired')], weeklyCapacity(60, null));
    expect(fitted.map(g => g.status)).toEqual(['achieved', 'active', 'retired']);
  });
});
