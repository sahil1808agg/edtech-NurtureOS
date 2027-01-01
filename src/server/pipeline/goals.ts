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
  /** The parent's title, exactly as chosen. */
  title: string;
  area: FindingArea;
  horizon: GoalHorizon;
  cycleDays: number;
  successSignal: string;
  sourceFindingIds: string[];
  /** The goal as the parent chose it — its title. */
  sourcePreference: string;
  status: 'active';
  /** A suggestion the parent ticked ('typical') or one they wrote ('parent'). */
  origin: GoalOrigin;
  activities: GoalsActivity[];
}

export interface GoalsOutput {
  /** One per input goal the model planned, in input order. */
  goals: GoalsGoal[];
  /** Input goals the model returned no usable plan for — not saved. */
  unplanned: string[];
}

const ActivitySchema = z.object({
  level: z.number().int(),
  kind: z.enum(['home', 'resource', 'local']),
  title: z.string().min(1),
  instructions: z.string(),
  steps: z.array(z.string().min(1)).min(2),
  materials: z.array(z.string().min(1)),
  estimatedMinutes: z.number().int().positive(),
  // A home activity often leaves these out rather than sending null — filled
  // in as null in runGoals, so one omission doesn't lose the whole response.
  resourceId: z.string().nullable().optional(),
  localQuery: z.string().nullable().optional(),
});

// area, cycleDays and levels are repaired in runGoals rather than enforced
// here — safeParse rejects the whole response over one bad field, which
// would lose every goal for a slip the code can fix.
const GoalsOutputSchema = z.object({
  goals: z
    .array(
      z.object({
        // Which input goal this plans (1-based, as numbered in the prompt) — see matchPlans.
        goal: z.number().int(),
        area: z.string(),
        // '3_months' is no longer a horizon (migration 0028) but is still
        // accepted here and raised to '6_months' in runGoals.
        horizon: z.enum(['3_months', '6_months', '1_year', 'multi_year']),
        cycleDays: z.number(),
        successSignal: z.string().min(1),
        sourceFindingIds: z.array(z.string()),
        activities: z.array(ActivitySchema),
      }),
    )
    .min(1),
});

export type GoalsInput = PromptInput;

/** A bank holds 2–4 activities (prompts/goals.ts); a longer one keeps its lowest levels — the next steps for the child. */
const MAX_BANK = 4;

/**
 * Plans the goals the parent chose (docs/specs/13-chosen-goals-only.md) and
 * tidies what comes back. Each entry names the input goal it plans by number
 * (matchPlans), so each keeps its input title and origin, and its input area
 * when one was given — the model's area only fills a missing one (unknown
 * codes become "other"). A "3_months" horizon becomes "6_months", cycleDays
 * is clamped to 7–30, finding ids not in the input are dropped, an activity
 * title already used (by an earlier goal, or in the child's other goals) is
 * dropped as long as the bank keeps one, and each bank is ordered by level,
 * cut to size and renumbered 1..n. An input goal with no matching entry
 * (none, or more than one), or no activities, is reported in `unplanned`.
 */
export async function runGoals(input: GoalsInput, familyId?: string, requestId?: string): Promise<StageResult<GoalsOutput>> {
  const result = await callModel('goals', buildGoalsMessage(input), GoalsOutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const findingIds = new Set(input.findings.map(f => f.id));
  const titleKey = (t: string) => t.trim().toLowerCase();
  const usedTitles = new Set((input.existingActivityTitles ?? []).map(titleKey));

  const goals: GoalsGoal[] = [];
  const unplanned: string[] = [];
  const plans = matchPlans(input.goals.length, result.value.goals);
  for (const [i, pick] of input.goals.entries()) {
    const g = plans[i];
    if (!g || g.activities.length === 0) {
      unplanned.push(pick.title);
      continue;
    }
    const area = pick.area && isFindingArea(pick.area) ? pick.area : isFindingArea(g.area) ? g.area : 'other';
    const bank: GoalsActivity[] = g.activities.map(a => ({ ...a, resourceId: a.resourceId ?? null, localQuery: a.localQuery ?? null }));
    const fresh = bank.filter(a => !usedTitles.has(titleKey(a.title)));
    const activities = fresh.length ? fresh : bank;
    activities.forEach(a => usedTitles.add(titleKey(a.title)));
    goals.push({
      title: pick.title,
      area,
      horizon: g.horizon === '3_months' ? '6_months' : g.horizon,
      cycleDays: Math.min(30, Math.max(7, Math.round(g.cycleDays))),
      successSignal: g.successSignal,
      sourceFindingIds: g.sourceFindingIds.filter(id => findingIds.has(id)),
      sourcePreference: pick.title,
      status: 'active',
      origin: pick.origin,
      activities: placeOuting([...activities].sort((a, b) => a.level - b.level))
        .slice(0, MAX_BANK)
        .map((a, i) => ({ ...a, level: i + 1 })),
    });
  }

  return { ...result, value: { goals, unplanned } };
}

/**
 * Which plan answers which input goal, by the goal number each plan carries
 * (1..goalCount, as numbered in the prompt) — never by position, so a plan
 * the model skipped or reordered can't land on the wrong goal. A number
 * that's out of range, or used by more than one plan, matches nothing: that
 * goal is left unplanned rather than given a plan that may be another's.
 */
export function matchPlans<P extends { goal: number }>(goalCount: number, plans: P[]): Array<P | undefined> {
  const byNumber = new Map<number, P[]>();
  for (const p of plans) byNumber.set(p.goal, [...(byNumber.get(p.goal) ?? []), p]);
  return Array.from({ length: goalCount }, (_, i) => {
    const matches = byNumber.get(i + 1) ?? [];
    return matches.length === 1 ? matches[0] : undefined;
  });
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
