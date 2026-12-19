import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildGoalsMessage, type GoalsInput as PromptInput } from '../prompts/goals.js';
import { isFindingArea, type FindingArea } from '../../lib/finding-areas.js';
import type { StageResult } from './types.js';
import type { GoalHorizon, GoalOrigin } from '../db/goals.js';

export interface GoalsActivity {
  level: number;
  kind: 'home' | 'resource' | 'local';
  title: string;
  instructions: string;
  steps: string[];
  materials: string[];
  estimatedMinutes: number;
  resourceId: string | null;
  /** Only for kind 'local' — resolved to real places before saving (resolve-local-activities.ts). */
  localQuery: string | null;
}

export interface GoalsGoal {
  /** Update mode: the existing goal this keeps or changes; null for a new goal. */
  existingGoalId: string | null;
  title: string;
  area: FindingArea;
  horizon: GoalHorizon;
  cycleDays: number;
  successSignal: string;
  sourceFindingIds: string[];
  sourcePreference: string | null;
  status: 'active' | 'upcoming';
  /** Where the goal came from: one the parent chose (chosenGoals), else built from findings/preferences. */
  origin: GoalOrigin;
  /** For a new goal, its whole bank; for an existing goal, only activities to add to its bank. */
  activities: GoalsActivity[];
}

export interface GoalsOutput {
  goals: GoalsGoal[];
  /** Update mode: existing goals to retire. */
  retiredGoalIds: string[];
}

const ActivitySchema = z.object({
  level: z.number().int(),
  kind: z.enum(['home', 'resource', 'local']),
  title: z.string().min(1),
  instructions: z.string(),
  steps: z.array(z.string().min(1)).min(2),
  materials: z.array(z.string().min(1)),
  estimatedMinutes: z.number().int().positive(),
  resourceId: z.string().nullable(),
  localQuery: z.string().nullable(),
});

// area, cycleDays and levels are repaired in runGoals rather than enforced
// here — safeParse rejects the whole response over one bad field, which
// would lose every goal for a slip the code can fix.
const GoalsOutputSchema = z.object({
  goals: z
    .array(
      z.object({
        existingGoalId: z.string().nullable().optional(),
        title: z.string().min(1),
        area: z.string(),
        horizon: z.enum(['3_months', '6_months', '1_year', 'multi_year']),
        cycleDays: z.number(),
        successSignal: z.string().min(1),
        sourceFindingIds: z.array(z.string()),
        sourcePreference: z.string().nullable(),
        status: z.enum(['active', 'upcoming']),
        // Empty is valid for an existing goal (bank unchanged); a new goal
        // without activities is dropped in runGoals.
        activities: z.array(ActivitySchema),
      }),
    )
    .min(1),
  retiredGoalIds: z.array(z.string()).optional(),
});

export type GoalsInput = PromptInput;

/** A bank holds 2–4 activities (prompts/goals.ts); a longer one keeps its lowest levels — the next steps for the child. */
const MAX_BANK = 4;
/** In update mode, at most this many activities are added to an existing goal's bank in one go. */
const MAX_ADDED = 2;

/**
 * Calls the goals model and tidies what comes back: unknown areas become
 * "other", cycleDays is clamped to 7–30, finding ids not in the input are
 * dropped, an activity title already used (by an earlier goal, or already
 * in an existing goal's bank) is dropped (as long as a new bank keeps at
 * least one), and each bank is ordered by level, cut to size and renumbered
 * 1..n. In update mode, existingGoalId and retiredGoalIds are kept only for
 * goals that really exist, and a new goal with no activities is dropped.
 * With chosenGoals, goals past the chosen count are ignored, and each keeps
 * its entry's area (when given) and origin.
 * Which goals end up active is settled afterwards (fitActiveGoals, and the
 * job keeps goals with a running cycle active).
 */
export async function runGoals(input: GoalsInput, familyId?: string, requestId?: string): Promise<StageResult<GoalsOutput>> {
  const result = await callModel('goals', buildGoalsMessage(input), GoalsOutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const findingIds = new Set(input.findings.map(f => f.id));
  const existingIds = new Set((input.existingGoals ?? []).map(g => g.goalId));
  const titleKey = (t: string) => t.trim().toLowerCase();
  const usedTitles = new Set((input.existingGoals ?? []).flatMap(g => g.activityTitles.map(titleKey)));

  // Chosen goals come back one per entry, in order (prompts/goals.ts) — so
  // the index says which entry a goal answers, and the parent's area wins.
  const chosen = input.chosenGoals ?? [];
  const goals: GoalsGoal[] = [];
  for (const [i, g] of result.value.goals.entries()) {
    if (chosen.length && i >= chosen.length) break;
    const pick = chosen[i];
    const area = pick?.area && isFindingArea(pick.area) ? pick.area : isFindingArea(g.area) ? g.area : 'other';
    const existingGoalId = g.existingGoalId && existingIds.has(g.existingGoalId) ? g.existingGoalId : null;
    const fresh = g.activities.filter(a => !usedTitles.has(titleKey(a.title)));
    const activities = fresh.length || existingGoalId ? fresh : g.activities;
    if (!existingGoalId && activities.length === 0) continue;
    activities.forEach(a => usedTitles.add(titleKey(a.title)));
    goals.push({
      ...g,
      existingGoalId,
      area,
      // A goal from the parent's own words (chat, preferences) is theirs even
      // when findings also fit it; only goals with no parent source are 'report'.
      origin: pick?.origin ?? (g.sourcePreference ? 'parent' : 'report'),
      cycleDays: Math.min(30, Math.max(7, Math.round(g.cycleDays))),
      sourceFindingIds: g.sourceFindingIds.filter(id => findingIds.has(id)),
      activities: placeOuting([...activities].sort((a, b) => a.level - b.level))
        .slice(0, existingGoalId ? MAX_ADDED : MAX_BANK)
        .map((a, i) => ({ ...a, level: i + 1 })),
    });
  }

  const kept = new Set(goals.map(g => g.existingGoalId).filter(Boolean));
  const retiredGoalIds = (result.value.retiredGoalIds ?? []).filter(id => existingIds.has(id) && !kept.has(id));

  return { ...result, value: { goals, retiredGoalIds } };
}

/**
 * An outing runs alongside home practice once a week, so a bank holds at
 * most one, at level 1 or 2 (prompts/goals.ts). Extra outings are dropped
 * while the bank keeps 2 activities, and an outing ordered past level 2 is
 * moved up to level 2. Takes the bank in level order.
 */
export function placeOuting(bank: GoalsActivity[]): GoalsActivity[] {
  let out = [...bank];
  let seen = false;
  out = out.filter(a => {
    if (a.kind !== 'local') return true;
    if (!seen) return (seen = true);
    return false;
  });
  if (out.length < 2) out = bank;
  const at = out.findIndex(a => a.kind === 'local');
  if (at > 1) out.splice(1, 0, ...out.splice(at, 1));
  return out;
}
