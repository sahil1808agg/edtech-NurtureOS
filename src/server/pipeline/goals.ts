import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildGoalsMessage, type GoalsInput as PromptInput } from '../prompts/goals.js';
import { isFindingArea, type FindingArea } from '../../lib/finding-areas.js';
import type { StageResult } from './types.js';
import type { GoalHorizon } from '../db/goals.js';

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
  title: string;
  area: FindingArea;
  horizon: GoalHorizon;
  cycleDays: number;
  successSignal: string;
  sourceFindingIds: string[];
  sourcePreference: string | null;
  status: 'active' | 'upcoming';
  activities: GoalsActivity[];
}

export interface GoalsOutput {
  goals: GoalsGoal[];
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
        title: z.string().min(1),
        area: z.string(),
        horizon: z.enum(['3_months', '6_months', '1_year', 'multi_year']),
        cycleDays: z.number(),
        successSignal: z.string().min(1),
        sourceFindingIds: z.array(z.string()),
        sourcePreference: z.string().nullable(),
        status: z.enum(['active', 'upcoming']),
        activities: z.array(ActivitySchema).min(1),
      }),
    )
    .min(1),
});

export type GoalsInput = PromptInput;

/** A bank holds 2–4 activities (prompts/goals.ts); a longer one keeps its lowest levels — the next steps for the child. */
const MAX_BANK = 4;

/**
 * Calls the goals model and tidies what comes back: unknown areas become
 * "other", cycleDays is clamped to 7–30, finding ids not in the input are
 * dropped, an activity title already used by an earlier goal is dropped
 * from later banks (as long as the bank keeps at least one), and each bank
 * is ordered by level, cut to MAX_BANK and renumbered 1..n. Which goals
 * end up active is settled afterwards by fitActiveGoals (goals/capacity.ts).
 */
export async function runGoals(input: GoalsInput, familyId?: string, requestId?: string): Promise<StageResult<GoalsOutput>> {
  const result = await callModel('goals', buildGoalsMessage(input), GoalsOutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const findingIds = new Set(input.findings.map(f => f.id));
  const usedTitles = new Set<string>();
  const goals: GoalsGoal[] = result.value.goals.map(g => {
    const titleKey = (t: string) => t.trim().toLowerCase();
    const fresh = g.activities.filter(a => !usedTitles.has(titleKey(a.title)));
    const activities = fresh.length ? fresh : g.activities;
    activities.forEach(a => usedTitles.add(titleKey(a.title)));
    return {
      ...g,
      area: isFindingArea(g.area) ? g.area : 'other',
      cycleDays: Math.min(30, Math.max(7, Math.round(g.cycleDays))),
      sourceFindingIds: g.sourceFindingIds.filter(id => findingIds.has(id)),
      activities: [...activities]
        .sort((a, b) => a.level - b.level)
        .slice(0, MAX_BANK)
        .map((a, i) => ({ ...a, level: i + 1 })),
    };
  });

  return { ...result, value: { goals } };
}
