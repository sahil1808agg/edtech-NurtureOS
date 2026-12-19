import { describe, it, expect } from 'vitest';
import { goalEvidence } from './goal-evidence.js';

const f = (id: string, kind: 'strength' | 'growth', area: string | null) => ({ id, kind, area, statement: `finding ${id}` });

describe('goalEvidence', () => {
  it('marks a goal needs work when its area has any growth finding', () => {
    const { byGoal } = goalEvidence([{ id: 'g1', area: 'maths' }], [f('a', 'strength', 'maths'), f('b', 'growth', 'maths')]);
    expect(byGoal.get('g1')).toMatchObject({ status: 'needs_work' });
    expect(byGoal.get('g1')!.strengths.map(x => x.id)).toEqual(['a']);
    expect(byGoal.get('g1')!.growth.map(x => x.id)).toEqual(['b']);
  });

  it('marks a goal going well when its area has only strengths', () => {
    const { byGoal } = goalEvidence([{ id: 'g1', area: 'reading_writing' }], [f('a', 'strength', 'reading_writing')]);
    expect(byGoal.get('g1')!.status).toBe('going_well');
  });

  it('marks a goal with nothing in its area as no evidence, and ignores findings with no area', () => {
    const { byGoal } = goalEvidence([{ id: 'g1', area: 'music_movement' }], [f('a', 'growth', 'maths'), f('b', 'growth', null)]);
    expect(byGoal.get('g1')).toEqual({ status: 'no_evidence', strengths: [], growth: [] });
  });

  it('gives goals in the same area the same findings', () => {
    const { byGoal } = goalEvidence(
      [{ id: 'g1', area: 'maths' }, { id: 'g2', area: 'maths' }],
      [f('a', 'growth', 'maths')],
    );
    expect(byGoal.get('g1')!.growth).toEqual(byGoal.get('g2')!.growth);
  });

  it('lists growth areas no goal covers, in area order, once each', () => {
    const { uncoveredGrowthAreas } = goalEvidence(
      [{ id: 'g1', area: 'maths' }],
      [f('a', 'growth', 'social_emotional'), f('b', 'growth', 'reading_writing'), f('c', 'growth', 'reading_writing'), f('d', 'growth', 'maths'), f('e', 'strength', 'arts')],
    );
    expect(uncoveredGrowthAreas).toEqual(['reading_writing', 'social_emotional']);
  });

  it('works with no findings at all', () => {
    const { byGoal, uncoveredGrowthAreas } = goalEvidence([{ id: 'g1', area: 'maths' }], []);
    expect(byGoal.get('g1')!.status).toBe('no_evidence');
    expect(uncoveredGrowthAreas).toEqual([]);
  });
});
