import { describe, it, expect } from 'vitest';
import { fitGoalChanges, summarizeGoalChanges, hasChanges, type ExistingGoalRef } from './goal-changes.js';
import { weeklyCapacity } from './capacity.js';
import { goalsSnapshot } from '../db/goal-proposals.js';
import { buildGoalsProposalForChat } from '../chat/summarize.js';
import type { GoalsGoal, GoalsOutput } from '../pipeline/goals.js';
import type { FindingArea } from '../../lib/finding-areas.js';

const existing = (id: string, title: string, area: FindingArea): ExistingGoalRef & { cycleDays: number } => ({
  id, title, area, successSignal: `${title} — check`, position: 1, cycleDays: 14,
});
const modelGoal = (title: string, area: FindingArea, over: Partial<GoalsGoal> = {}): GoalsGoal => ({
  existingGoalId: null, title, area, horizon: '1_year', cycleDays: 14, successSignal: `${title} — check`,
  sourceFindingIds: [], sourcePreference: null, status: 'active', origin: 'parent',
  activities: [{ level: 1, kind: 'home', title: `${title} practice`, instructions: '', steps: ['a', 'b'], materials: [], estimatedMinutes: 10, resourceId: null, localQuery: null }],
  ...over,
});

// Age 6 with no weekly time set: 160 min/week, 4 goals fit.
const capacity = weeklyCapacity(76, null);
const current = [
  existing('read', 'Recognise familiar words', 'reading_writing'),
  existing('maths', 'Solve trickier maths problems', 'maths'),
  existing('social', 'Take turns in group games', 'social_emotional'),
  existing('explore', 'Explore new interests', 'other'),
];

describe('summarizeGoalChanges', () => {
  it('reports what would be added, changed, dropped and kept', () => {
    const output: GoalsOutput = {
      goals: [
        modelGoal('Get ready for the IMO Maths Olympiad', 'maths', { existingGoalId: 'maths', activities: [] }),
        modelGoal('Be street smart', 'social_emotional', { existingGoalId: 'social', activities: [] }),
        modelGoal('Run, jump and throw with control', 'music_movement'),
      ],
      retiredGoalIds: ['explore'],
    };
    const running = new Set(['explore']);
    const s = summarizeGoalChanges(fitGoalChanges(output, current, running, capacity), current, running);
    expect(s.added.map(g => g.title)).toEqual(['Run, jump and throw with control']);
    expect(s.changed.map(c => [c.from, c.to])).toEqual([
      ['Solve trickier maths problems', 'Get ready for the IMO Maths Olympiad'],
      ['Take turns in group games', 'Be street smart'],
    ]);
    expect(s.dropped).toEqual([{ title: 'Explore new interests', area: 'other', hadPlan: true }]);
    expect(s.kept.map(g => g.title)).toEqual(['Recognise familiar words']);
    expect(hasChanges(s)).toBe(true);
  });

  it('drops an existing goal that no longer fits the week, even if the model kept quiet about it', () => {
    const output: GoalsOutput = { goals: [modelGoal('Learn chess', 'other')], retiredGoalIds: [] };
    const s = summarizeGoalChanges(fitGoalChanges(output, current, new Set(), capacity), current, new Set());
    expect(s.added.map(g => g.title)).toEqual(['Learn chess']);
    expect(s.dropped).toHaveLength(1);
    expect(s.added.length + s.kept.length).toBe(4);
  });

  it('has no changes when the model returns the goals as they are', () => {
    const output: GoalsOutput = {
      goals: [modelGoal('Recognise familiar words', 'reading_writing', { existingGoalId: 'read', successSignal: 'Recognise familiar words — check', activities: [] })],
      retiredGoalIds: [],
    };
    const s = summarizeGoalChanges(fitGoalChanges(output, current, new Set(), capacity), current, new Set());
    expect(hasChanges(s)).toBe(false);
    expect(s.kept).toHaveLength(4);
  });
});

describe('buildGoalsProposalForChat', () => {
  it('lists each change and says nothing is saved yet', () => {
    const text = buildGoalsProposalForChat('Reyansh', {
      added: [{ title: 'Run, jump and throw', area: 'music_movement' }],
      changed: [{ from: 'Take turns', to: 'Be street smart', area: 'social_emotional', newActivities: 0 }],
      dropped: [{ title: 'Explore new interests', area: 'other', hadPlan: true }],
      kept: [{ title: 'Recognise familiar words', area: 'reading_writing' }],
    });
    expect(text).toContain('nothing is saved until you say so');
    expect(text).toContain('**Add:** Run, jump and throw (Music & movement)');
    expect(text).toContain('**Change:** “Take turns” → “Be street smart”');
    expect(text).toContain('**Drop:** Explore new interests (its current plan would stop)');
    expect(text).toContain('**Stays as it is:** Recognise familiar words');
  });
});

describe('goalsSnapshot', () => {
  it('is the same whatever order the goals come in', () => {
    expect(goalsSnapshot([current[1], current[0]], [])).toBe(goalsSnapshot([current[0], current[1]], []));
  });

  it('changes when a goal is renamed, added, or its plan starts', () => {
    const base = goalsSnapshot(current, []);
    expect(goalsSnapshot([{ ...current[0], title: 'Read chapter books' }, ...current.slice(1)], [])).not.toBe(base);
    expect(goalsSnapshot(current.slice(1), [])).not.toBe(base);
    expect(goalsSnapshot(current, [{ goalId: 'read' }])).not.toBe(base);
  });
});
