import { describe, it, expect } from 'vitest';
import { placeOuting, matchPlans, type GoalsActivity } from './goals.js';

const a = (title: string, kind: GoalsActivity['kind'] = 'home'): GoalsActivity => ({
  level: 1, kind, title, instructions: '', steps: ['one', 'two'], materials: [], estimatedMinutes: 10, resourceId: null, localQuery: null,
});
const titles = (bank: GoalsActivity[]) => bank.map(x => x.title);

describe('placeOuting', () => {
  it('leaves a bank with its outing at level 1 or 2 alone', () => {
    expect(titles(placeOuting([a('h1'), a('pool', 'local'), a('h2')]))).toEqual(['h1', 'pool', 'h2']);
  });

  it('moves an outing ordered past level 2 up to level 2', () => {
    expect(titles(placeOuting([a('h1'), a('h2'), a('h3'), a('pool', 'local')]))).toEqual(['h1', 'pool', 'h2', 'h3']);
  });

  it('keeps only the first outing', () => {
    expect(titles(placeOuting([a('pool', 'local'), a('h1'), a('class', 'local')]))).toEqual(['pool', 'h1']);
  });

  it('keeps a second outing rather than leave fewer than 2 activities', () => {
    expect(titles(placeOuting([a('pool', 'local'), a('class', 'local')]))).toEqual(['pool', 'class']);
  });
});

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
