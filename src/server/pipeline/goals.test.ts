import { describe, it, expect } from 'vitest';
import { placeOuting, type GoalsActivity } from './goals.js';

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
