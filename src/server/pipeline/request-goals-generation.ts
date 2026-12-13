import { serviceClient } from '../../lib/db/clients.js';
import { assertConsent } from '../consent/assert.js';
import { ConsentError } from '../consent/policy.js';
import { enqueue } from '../queue/enqueue.js';
import { childHasGoals } from '../db/goals.js';
import { getFindingsForChat } from '../db/findings.js';
import { getChild, getFamilyConstraints } from '../db/plans.js';

export type RequestGoalsGenerationResult = { ok: true } | { ok: false; status: number; error: string; reason?: string };

/**
 * The single on-request entry point for building a child's goals (spec 09,
 * flow 1) — what the "Set up goals" button and the chat tool will call.
 * Mirrors requestPlanRegeneration: consent first, then something to build
 * from, then one job per child at a time (pg-boss singletonKey).
 */
export async function requestGoalsGeneration(childId: string): Promise<RequestGoalsGenerationResult> {
  try {
    await assertConsent(serviceClient(), childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) {
      return { ok: false, status: 403, error: 'No live consent to set goals for this child.', reason: err.reason };
    }
    throw err;
  }

  if (await childHasGoals(childId)) {
    return { ok: false, status: 409, error: 'This child already has goals.' };
  }

  const child = await getChild(childId);
  const [findings, constraints] = await Promise.all([getFindingsForChat(childId), getFamilyConstraints(child.familyId)]);
  if (findings.length === 0 && !constraints.otherConstraints) {
    return { ok: false, status: 409, error: 'There is nothing to set goals from yet — upload a report or tell us what you’d like to work on.' };
  }

  const jobId = await enqueue('goals.generate', { childId, requestId: crypto.randomUUID() }, { singletonKey: `goals:${childId}` });
  if (!jobId) return { ok: false, status: 409, error: 'Goals for this child are already being set up.' };

  return { ok: true };
}
