import { describe, it, expect } from 'vitest';
import { matchResults } from './corroborate.js';

const narratives = [
  { id: 'n1', reportId: 'r', subject: 'English', text: 'Aarav reads with   expression.\nHe is still working on longer words.' },
];

describe('matchResults', () => {
  it('matches answers to findings by number, in any order', () => {
    const out = matchResults(2, [
      { n: 2, verdict: 'not_mentioned', quote: null, narrativeId: null },
      { n: 1, verdict: 'corroborated', quote: 'Aarav reads with expression.', narrativeId: 'n1' },
    ], narratives);
    expect(out.map(r => r.verdict)).toEqual(['corroborated', 'not_mentioned']);
  });

  it('accepts a quote that differs only in spacing or case', () => {
    const [r] = matchResults(1, [{ n: 1, verdict: 'corroborated', quote: 'aarav reads with expression. he is still working', narrativeId: 'n1' }], narratives);
    expect(r.verdict).toBe('corroborated');
  });

  it('downgrades a quote that is not in the comment, and a conflict with no quote', () => {
    const out = matchResults(2, [
      { n: 1, verdict: 'corroborated', quote: 'Aarav loves maths.', narrativeId: 'n1' },
      { n: 2, verdict: 'conflicting', quote: null, narrativeId: null },
    ], narratives);
    expect(out.map(r => r.verdict)).toEqual(['not_mentioned', 'not_mentioned']);
  });

  it('treats a missing or repeated answer as not mentioned', () => {
    const out = matchResults(2, [
      { n: 1, verdict: 'corroborated', quote: 'Aarav reads with expression.', narrativeId: 'n1' },
      { n: 1, verdict: 'corroborated', quote: 'Aarav reads with expression.', narrativeId: 'n1' },
    ], narratives);
    expect(out.map(r => r.verdict)).toEqual(['not_mentioned', 'not_mentioned']);
  });
});
