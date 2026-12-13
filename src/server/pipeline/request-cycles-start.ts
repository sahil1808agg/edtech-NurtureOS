import { serviceClient } from '../../lib/db/clients.js';
import { assertConsent } from '../consent/assert.js';
import { ConsentError } from '../consent/policy.js';
import { enqueue } from '../queue/enqueue.js';
import { childHasGoals } from '../db/goals.js';
import { goalsNeedingCycles } from '../queue/jobs/cycles-start.js';

export type RequestCyclesStartResult = { ok: true } | { ok: false; status: number; error: string; reason?: string };

/**
 * The single on-request entry point for building a plan from a child's
 * goals (spec 09, flow 2) — the "Build a plan" button in chat and on the
 * Report & plan tab. Same shape as requestGoalsGeneration: consent, then
 * something to start, then one job per child at a time.
 */
export async function requestCyclesStart(childId: string): Promise<RequestCyclesStartResult> {
  try {
    await assertConsent(serviceClient(), childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) {
      return { ok: false, status: 403, error: 'No live consent to build a plan for this child.', reason: err.reason };
    }
    throw err;
  }

  if (!(await childHasGoals(childId))) {
    return { ok: false, status: 409, error: 'Set long-term goals first — the plan is built from them.' };
  }
  if ((await goalsNeedingCycles(childId)).length === 0) {
    return { ok: false, status: 409, error: 'Every goal you’re working on already has a plan running.' };
  }

  const jobId = await enqueue('cycles.start', { childId, requestId: crypto.randomUUID() }, { singletonKey: `cycles:${childId}` });
  if (!jobId) return { ok: false, status: 409, error: 'The plan is already being built.' };

  return { ok: true };
}
