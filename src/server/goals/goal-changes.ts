import type { FindingArea } from '../../lib/finding-areas.js';
import type { GoalsGoal, GoalsOutput } from '../pipeline/goals.js';
import { fitActiveGoals, type WeeklyCapacity } from './capacity.js';

/**
 * Turns the goals step's output into what actually happens to a child's goals
 * — which are kept, changed, added and dropped — in code, so the preview the
 * parent confirms (docs: migration 0025) and the save that follows can never
 * disagree. Pure: no database, no model.
 */

/** The bits of an existing goal this needs. */
export interface ExistingGoalRef {
  id: string;
  title: string;
  area: FindingArea;
  successSignal: string;
  position: number;
}

export type Slot<G extends ExistingGoalRef> = {
  area: FindingArea;
  status: string;
  ref: { kind: 'model'; goal: GoalsGoal } | { kind: 'untouched'; goal: G };
};

export interface FittedGoalChanges<G extends ExistingGoalRef> {
  /** Goals the child ends up with: the model's (new or changed) and existing ones it didn't mention. */
  keep: Slot<G>[];
  /** Existing goals to retire: the ones the model retired, then any that no longer fit the week. */
  retire: G[];
}

/**
 * Only as many goals as fit the week are kept, all active. Priority: a goal
 * mid-cycle first (it's kept whatever the limit says), then the model's goals
 * in its order, then existing goals it didn't mention. fitActiveGoals
 * enforces maxActiveGoals and each goal's minimum dose; anything it leaves
 * out is dropped — a new goal isn't saved, an existing one is retired.
 */
export function fitGoalChanges<G extends ExistingGoalRef>(
  output: GoalsOutput,
  existing: G[],
  runningGoalIds: Set<string>,
  capacity: WeeklyCapacity,
): FittedGoalChanges<G> {
  const returned = new Set(output.goals.map(g => g.existingGoalId).filter(Boolean));
  const untouched = existing.filter(g => !returned.has(g.id) && !output.retiredGoalIds.includes(g.id));

  const goalId = (s: Slot<G>) => (s.ref.kind === 'model' ? s.ref.goal.existingGoalId ?? '' : s.ref.goal.id);
  const runningFirst = (s: Slot<G>) => (runningGoalIds.has(goalId(s)) ? 0 : 1);
  const slots: Slot<G>[] = [
    ...output.goals.map(g => ({ area: g.area, status: 'active', ref: { kind: 'model' as const, goal: g } })),
    ...untouched.map(g => ({ area: g.area, status: 'active', ref: { kind: 'untouched' as const, goal: g } })),
  ].sort((a, b) => runningFirst(a) - runningFirst(b));

  const fitted = fitActiveGoals(slots, capacity).map(s => (runningFirst(s) === 0 ? { ...s, status: 'active' } : s));
  const keep = fitted.filter(s => s.status === 'active');
  const overLimit = fitted
    .filter(s => s.status !== 'active')
    .map(s => existing.find(e => e.id === goalId(s)))
    .filter((g): g is G => g !== undefined);

  return { keep, retire: [...existing.filter(g => output.retiredGoalIds.includes(g.id)), ...overLimit] };
}

export interface GoalChangeSummary {
  added: Array<{ title: string; area: FindingArea }>;
  /** An existing goal the model changed: renamed, a new success check, or new activities. */
  changed: Array<{ from: string; to: string; area: FindingArea; newActivities: number }>;
  dropped: Array<{ title: string; area: FindingArea; hadPlan: boolean }>;
  kept: Array<{ title: string; area: FindingArea }>;
}

/** What the parent is shown before confirming. */
export function summarizeGoalChanges<G extends ExistingGoalRef>(
  fitted: FittedGoalChanges<G>,
  existing: G[],
  runningGoalIds: Set<string>,
): GoalChangeSummary {
  const summary: GoalChangeSummary = { added: [], changed: [], dropped: [], kept: [] };
  for (const slot of fitted.keep) {
    if (slot.ref.kind === 'untouched') {
      summary.kept.push({ title: slot.ref.goal.title, area: slot.ref.goal.area });
      continue;
    }
    const g = slot.ref.goal;
    const current = g.existingGoalId ? existing.find(e => e.id === g.existingGoalId) : undefined;
    if (!current) summary.added.push({ title: g.title, area: g.area });
    else if (current.title !== g.title || current.successSignal !== g.successSignal || g.activities.length)
      summary.changed.push({ from: current.title, to: g.title, area: g.area, newActivities: g.activities.length });
    else summary.kept.push({ title: current.title, area: current.area });
  }
  summary.dropped = fitted.retire.map(g => ({ title: g.title, area: g.area, hadPlan: runningGoalIds.has(g.id) }));
  return summary;
}

export function hasChanges(s: GoalChangeSummary): boolean {
  return s.added.length + s.changed.length + s.dropped.length > 0;
}
