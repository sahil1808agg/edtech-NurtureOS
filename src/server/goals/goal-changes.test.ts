import { describe, it, expect } from 'vitest';
import { fitNewGoals } from './goal-changes.js';
import { weeklyCapacity } from './capacity.js';
import type { FindingArea } from '../../lib/finding-areas.js';

const goal = (title: string, area: FindingArea) => ({ title, area });

// Age 6 with no weekly time set: 160 min/week, 4 goals fit.
const roomy = weeklyCapacity(76, null);
// 60 min/week: 2 goals fit.
const tight = weeklyCapacity(76, 60);

describe('fitNewGoals', () => {
  it('saves every chosen goal that fits', () => {
    const { fits, overLimit } = fitNewGoals([goal('Read', 'reading_writing'), goal('Swim', 'music_movement')], [], roomy);
    expect(fits.map(g => g.title)).toEqual(['Read', 'Swim']);
    expect(overLimit).toEqual([]);
  });

  it('puts existing goals first, so a new goal never pushes one out', () => {
    const existing = [goal('Read', 'reading_writing'), goal('Maths', 'maths')];
    const { fits, overLimit } = fitNewGoals([goal('Swim', 'music_movement')], existing, tight);
    expect(fits).toEqual([]);
    expect(overLimit.map(g => g.title)).toEqual(['Swim']);
  });

  it('keeps chosen goals in order and leaves out the ones past the limit', () => {
    const { fits, overLimit } = fitNewGoals(
      [goal('Read', 'reading_writing'), goal('Maths', 'maths'), goal('Swim', 'music_movement')],
      [],
      tight,
    );
    expect(fits.map(g => g.title)).toEqual(['Read', 'Maths']);
    expect(overLimit.map(g => g.title)).toEqual(['Swim']);
  });
});
