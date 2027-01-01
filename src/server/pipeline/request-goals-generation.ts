import { serviceClient } from '../../lib/db/clients.js';
import { assertConsent } from '../consent/assert.js';
import { ConsentError } from '../consent/policy.js';
import { enqueue } from '../queue/enqueue.js';
import { getGoals } from '../db/goals.js';
import type { ChosenGoal } from '../queue/jobs/goals-generate.js';

export type RequestGoalsGenerationResult =
  | { ok: true; mode: 'create' | 'update' }
  | { ok: false; status: number; error: string; reason?: string };

/**
 * The single entry point for adding goals the parent chose
 * (docs/specs/13-chosen-goals-only.md): goal setup's "Set these goals", the
 * Slack Choose goals form, and chat's add_goal. Consent first, then one job
 * per child at a time (pg-boss singletonKey). A child who already has goals
 * gets these added alongside them — `mode` says which.
 */
export async function requestGoalsGeneration(childId: string, opts: { chosenGoals: ChosenGoal[] }): Promise<RequestGoalsGenerationResult> {
  try {
    await assertConsent(serviceClient(), childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) {
      return { ok: false, status: 403, error: 'No live consent to set goals for this child.', reason: err.reason };
    }
    throw err;
  }

  if (opts.chosenGoals.length === 0) return { ok: false, status: 400, error: 'Choose at least one goal.' };

  const existing = await getGoals(childId, { statuses: ['active'] });

  const jobId = await enqueue(
    'goals.generate',
    { childId, requestId: crypto.randomUUID(), chosenGoals: opts.chosenGoals },
    { singletonKey: `goals:${childId}` },
  );
  if (!jobId) return { ok: false, status: 409, error: 'Goals for this child are already being updated.' };

  return { ok: true, mode: existing.length ? 'update' : 'create' };
}
