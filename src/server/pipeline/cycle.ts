import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildCycleMessage, type CycleInput as PromptInput } from '../prompts/cycle.js';
import type { StageResult } from './types.js';

export interface CyclePlan {
  goalId: string;
  focus: string;
  checkpoint: string;
  activities: Array<{ activityId: string; timesPerWeek: number }>;
}

export interface CycleOutput {
  cycles: CyclePlan[];
}

// Loose on numbers and ids: fitCycle (goals/cycle-fit.ts) drops ids that
// aren't in the goal's bank and clamps frequencies, so one slip there
// shouldn't fail every goal's cycle.
const CycleOutputSchema = z.object({
  cycles: z.array(
    z.object({
      goalId: z.string(),
      focus: z.string().min(1),
      checkpoint: z.string().min(1),
      activities: z.array(z.object({ activityId: z.string(), timesPerWeek: z.number() })),
    }),
  ),
});

export type CycleInput = PromptInput;

/** One call for every goal starting a cycle; cycles for goals not in the input are dropped. */
export async function runCycles(input: CycleInput, familyId?: string, requestId?: string): Promise<StageResult<CycleOutput>> {
  const result = await callModel('cycle', buildCycleMessage(input), CycleOutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const goalIds = new Set(input.goals.map(g => g.goalId));
  return { ...result, value: { cycles: result.value.cycles.filter(c => goalIds.has(c.goalId)) } };
}
