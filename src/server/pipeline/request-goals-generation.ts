import { serviceClient } from '../../lib/db/clients.js';
import { assertConsent } from '../consent/assert.js';
import { ConsentError } from '../consent/policy.js';
import { enqueue } from '../queue/enqueue.js';
import { getGoals } from '../db/goals.js';
import { getFindingsForChat } from '../db/findings.js';
import { getChild, getFamilyConstraints } from '../db/plans.js';
import type { ChosenGoal } from '../queue/jobs/goals-generate.js';

export type RequestGoalsGenerationResult =
  | { ok: true; mode: 'create' | 'update' }
  | { ok: false; status: number; error: string; reason?: string };

/**
 * The single on-request entry point for setting or updating a child's goals
 * (spec 09, flows 1 and 5) — the "Set long-term goals" button and chat's
 * update_goals tool. Mirrors requestPlanRegeneration: consent first, then
 * something to build from, then one job per child at a time (pg-boss
 * singletonKey).
 *
 * `allowUpdate` is false for the buttons that only ever set goals the first
 * time (including goal setup's "Set these goals", which passes `chosenGoals` —
 * docs/specs/10-goals-first.md — and needs no report); chat passes true along with what the parent asked for, so an
 * existing set is updated rather than refused.
 */
export async function requestGoalsGeneration(
  childId: string,
  opts: { allowUpdate?: boolean; parentRequest?: string | null; chosenGoals?: ChosenGoal[] } = {},
): Promise<RequestGoalsGenerationResult> {
  try {
    await assertConsent(serviceClient(), childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) {
      return { ok: false, status: 403, error: 'No live consent to set goals for this child.', reason: err.reason };
    }
    throw err;
  }

  const existing = await getGoals(childId, { statuses: ['active'] });
  if (existing.length > 0 && !opts.allowUpdate) {
    return { ok: false, status: 409, error: 'This child already has goals.' };
  }

  const child = await getChild(childId);
  const [findings, constraints] = await Promise.all([getFindingsForChat(childId), getFamilyConstraints(child.familyId)]);
  const chosenGoals = opts.chosenGoals ?? [];
  if (existing.length === 0 && findings.length === 0 && !constraints.otherConstraints && !opts.parentRequest && !chosenGoals.length) {
    return { ok: false, status: 409, error: 'There is nothing to set goals from yet — upload a report or tell us what you’d like to work on.' };
  }

  const jobId = await enqueue(
    'goals.generate',
    { childId, requestId: crypto.randomUUID(), parentRequest: opts.parentRequest ?? null, chosenGoals },
    { singletonKey: `goals:${childId}` },
  );
  if (!jobId) return { ok: false, status: 409, error: 'Goals for this child are already being updated.' };

  return { ok: true, mode: existing.length ? 'update' : 'create' };
}
