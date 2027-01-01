import { describe, it, expect } from 'vitest';
import { matchPlans } from './goals.js';

describe('matchPlans', () => {
  const plan = (goal: number, name: string) => ({ goal, name });
  const names = (ps: Array<{ name: string } | undefined>) => ps.map(p => p?.name ?? null);

  it('matches plans to goals by number, whatever order they come in', () => {
    expect(names(matchPlans(3, [plan(3, 'swim'), plan(1, 'read'), plan(2, 'turns')]))).toEqual(['read', 'turns', 'swim']);
  });

  it('leaves a skipped goal unplanned instead of shifting the others onto it', () => {
    expect(names(matchPlans(3, [plan(1, 'read'), plan(3, 'swim')]))).toEqual(['read', null, 'swim']);
  });

  it('matches nothing to a number used twice, or one out of range', () => {
    expect(names(matchPlans(2, [plan(1, 'read'), plan(1, 'read again'), plan(2, 'turns'), plan(7, 'stray')]))).toEqual([null, 'turns']);
  });
});
