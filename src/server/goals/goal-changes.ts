import type { FindingArea } from '../../lib/finding-areas.js';
import { fitActiveGoals, type WeeklyCapacity } from './capacity.js';

/**
 * Which newly chosen goals fit alongside the child's current ones
 * (docs/specs/13-chosen-goals-only.md). Existing goals always come first and
 * are never retired to make room — only the parent drops a goal (drop_goal).
 * fitActiveGoals enforces maxActiveGoals and each goal's minimum weekly dose;
 * a new goal it leaves out isn't saved. Pure: no database, no model.
 */
export function fitNewGoals<G extends { area: FindingArea }>(
  newGoals: G[],
  existing: Array<{ area: FindingArea }>,
  capacity: WeeklyCapacity,
): { fits: G[]; overLimit: G[] } {
  const slots = [
    ...existing.map(g => ({ area: g.area, status: 'active', goal: null as G | null })),
    ...newGoals.map(g => ({ area: g.area, status: 'active', goal: g as G | null })),
  ];
  const fitted = fitActiveGoals(slots, capacity);
  const fits: G[] = [];
  const overLimit: G[] = [];
  for (const s of fitted) {
    if (!s.goal) continue;
    (s.status === 'active' ? fits : overLimit).push(s.goal);
  }
  return { fits, overLimit };
}
