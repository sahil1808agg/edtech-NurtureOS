import { serviceClient } from '../../lib/db/clients.js';
import { assertConsent } from '../consent/assert.js';
import { ConsentError } from '../consent/policy.js';
import { enqueue } from '../queue/enqueue.js';

export type RequestGoalSuggestionsResult =
  | { ok: true }
  | { ok: false; status: number; error: string; reason?: string };

/**
 * The on-request entry point for suggesting typical goals
 * (docs/specs/10-goals-first.md): the goal setup page's first visit and its
 * "Suggest different goals" button. Consent first, then one job per child at
 * a time; a previous failure is cleared so the page shows it's working again.
 */
export async function requestGoalSuggestions(childId: string): Promise<RequestGoalSuggestionsResult> {
  try {
    await assertConsent(serviceClient(), childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) {
      return { ok: false, status: 403, error: 'No live consent to suggest goals for this child.', reason: err.reason };
    }
    throw err;
  }

  await serviceClient().from('children').update({ goal_suggestions_error: null }).eq('id', childId);

  const jobId = await enqueue('goal-suggestions.generate', { childId, requestId: crypto.randomUUID() }, { singletonKey: `suggestions:${childId}` });
  if (!jobId) return { ok: false, status: 409, error: 'Goals are already being suggested.' };
  return { ok: true };
}
