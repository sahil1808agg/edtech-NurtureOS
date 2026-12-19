import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildGoalSuggestionsMessage, type GoalSuggestionsInput } from '../prompts/goal-suggestions.js';
import { isFindingArea, type FindingArea } from '../../lib/finding-areas.js';
import type { StageResult } from './types.js';

export interface SuggestedGoal {
  title: string;
  area: FindingArea;
  reason: string;
}

// area is repaired below rather than enforced here, so one bad code doesn't
// lose every suggestion.
const OutputSchema = z.object({
  suggestions: z
    .array(z.object({ title: z.string().min(1), area: z.string(), reason: z.string() }))
    .min(1),
});

const MAX_SUGGESTIONS = 6;

/**
 * Calls the suggestions model and tidies what comes back: unknown areas
 * become "other", titles already suggested before (or repeated in this
 * response) are dropped, and the list is cut to 6.
 */
export async function runGoalSuggestions(
  input: GoalSuggestionsInput,
  familyId?: string,
  requestId?: string,
): Promise<StageResult<SuggestedGoal[]>> {
  const result = await callModel('goal_suggestions', buildGoalSuggestionsMessage(input), OutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const key = (t: string) => t.trim().toLowerCase();
  const seen = new Set(input.excludeTitles.map(key));
  const suggestions: SuggestedGoal[] = [];
  for (const s of result.value.suggestions) {
    const title = s.title.trim();
    if (seen.has(key(title))) continue;
    seen.add(key(title));
    suggestions.push({ title, area: isFindingArea(s.area) ? s.area : 'other', reason: s.reason.trim() });
  }

  return { ...result, value: suggestions.slice(0, MAX_SUGGESTIONS) };
}
