import { describe, it, expect } from 'vitest';
import { capClaims, MAX_CLAIMS, MAX_CLAIMS_PER_AREA } from './analyse.js';
import { levelName } from '../../lib/ontology/scales.js';

describe('capClaims', () => {
  it('keeps at most 2 per area, in the model’s order', () => {
    const out = capClaims([{ area: 'maths', n: 1 }, { area: 'maths', n: 2 }, { area: 'maths', n: 3 }, { area: 'arts', n: 4 }]);
    expect(out.map(c => c.n)).toEqual([1, 2, 4]);
    expect(MAX_CLAIMS_PER_AREA).toBe(2);
  });

  it('keeps at most 10 in total', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'];
    const claims = areas.flatMap(area => [{ area }, { area }]);
    expect(capClaims(claims)).toHaveLength(MAX_CLAIMS);
  });
});

describe('levelName', () => {
  it('names a coded level', () => {
    expect(levelName('IB_OPCE', 'p')).toBe('Proficient');
  });

  it('falls back to the printed grade when the scale has no names', () => {
    expect(levelName('CAIE_AG', 'B')).toBe('B');
  });

  it('is null when there is no value', () => {
    expect(levelName('IB_OPCE', '-')).toBeNull();
  });
});
