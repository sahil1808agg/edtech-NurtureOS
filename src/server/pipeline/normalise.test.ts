import { describe, it, expect } from 'vitest';
import { matchByNumber, labelKey } from './normalise.js';

const codes = new Set(['LANG.READ.FLUENCY', 'HINDI.READ']);

describe('matchByNumber', () => {
  it('matches answers to labels by number, whatever order they come in', () => {
    const out = matchByNumber(2, [
      { n: 2, skillId: 'HINDI.READ', confidence: 0.9 },
      { n: 1, skillId: 'LANG.READ.FLUENCY', confidence: 0.8 },
    ], codes);
    expect(out.map(m => m.skillId)).toEqual(['LANG.READ.FLUENCY', 'HINDI.READ']);
  });

  it('leaves a label unmatched when its answer is missing, repeated or not a candidate', () => {
    const out = matchByNumber(3, [
      { n: 1, skillId: 'LANG.READ.FLUENCY', confidence: 0.8 },
      { n: 1, skillId: 'HINDI.READ', confidence: 0.8 },
      { n: 3, skillId: 'MADE.UP', confidence: 0.9 },
    ], codes);
    expect(out).toEqual([
      { skillId: null, confidence: 0 },
      { skillId: null, confidence: 0 },
      { skillId: null, confidence: 0 },
    ]);
  });

  it('keeps a confident "no match"', () => {
    expect(matchByNumber(1, [{ n: 1, skillId: null, confidence: 0.95 }], codes)).toEqual([{ skillId: null, confidence: 0.95 }]);
  });
});

describe('labelKey', () => {
  it('tells the same label apart by subject and section, ignoring case and spacing', () => {
    expect(labelKey({ label: 'Reading', subject: 'English', section: null })).not.toBe(labelKey({ label: 'Reading', subject: 'Hindi', section: null }));
    expect(labelKey({ label: ' Reading ', subject: 'English', section: null })).toBe(labelKey({ label: 'reading', subject: 'english', section: null }));
  });
});
