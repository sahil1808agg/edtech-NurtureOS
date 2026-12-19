import { serviceClient } from '../../lib/db/clients.js';
import type { FindingArea } from '../../lib/finding-areas.js';

// Goals suggested as typical for a child's age, grade and board (migration
// 0024, docs/specs/10-goals-first.md). Written by the service role only.

export type SuggestionStatus = 'suggested' | 'chosen' | 'dismissed';

export interface GoalSuggestion {
  id: string;
  title: string;
  area: FindingArea;
  reason: string;
  position: number;
  status: SuggestionStatus;
}

const COLUMNS = 'id, title, area, reason, position, status';

/** The suggestions currently on offer (status 'suggested'), in position order. */
export async function getSuggestions(childId: string): Promise<GoalSuggestion[]> {
  const { data, error } = await serviceClient()
    .from('goal_suggestions')
    .select(COLUMNS)
    .eq('child_id', childId)
    .eq('status', 'suggested')
    .order('position');
  if (error) throw new Error(`fetching goal suggestions for child ${childId}: ${error.message}`);
  return (data ?? []) as GoalSuggestion[];
}

/** Every title ever suggested for the child — so "Suggest different goals" doesn't repeat them. */
export async function getSuggestedTitles(childId: string): Promise<string[]> {
  const { data, error } = await serviceClient().from('goal_suggestions').select('title').eq('child_id', childId);
  if (error) throw new Error(`fetching goal suggestion titles for child ${childId}: ${error.message}`);
  return (data ?? []).map(r => r.title as string);
}

/** Replaces what's on offer: earlier 'suggested' rows become 'dismissed', then the new ones are saved. */
export async function replaceSuggestions(
  familyId: string,
  childId: string,
  suggestions: Array<{ title: string; area: FindingArea; reason: string }>,
): Promise<void> {
  const admin = serviceClient();
  const { error: dismissError } = await admin
    .from('goal_suggestions')
    .update({ status: 'dismissed' })
    .eq('child_id', childId)
    .eq('status', 'suggested');
  if (dismissError) throw new Error(`dismissing goal suggestions for child ${childId}: ${dismissError.message}`);

  if (!suggestions.length) return;
  const { error } = await admin.from('goal_suggestions').insert(
    suggestions.map((s, i) => ({ family_id: familyId, child_id: childId, title: s.title, area: s.area, reason: s.reason, position: i + 1 })),
  );
  if (error) throw new Error(`saving goal suggestions for child ${childId}: ${error.message}`);
}

/** Marks the suggestions the parent picked as 'chosen'. */
export async function markSuggestionsChosen(childId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { error } = await serviceClient().from('goal_suggestions').update({ status: 'chosen' }).eq('child_id', childId).in('id', ids);
  if (error) throw new Error(`marking goal suggestions chosen for child ${childId}: ${error.message}`);
}
