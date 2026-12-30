import type { PgBoss, JobWithMetadata } from 'pg-boss';
import { serviceClient } from '../../../lib/db/clients.js';
import { runGoalSuggestions } from '../../pipeline/goal-suggestions.js';
import { ageMonthsFromDob, getFamilyConstraints } from '../../db/plans.js';
import { getSuggestedTitles, replaceSuggestions } from '../../db/goal-suggestions.js';
import { notifySuggestionsIfSlack } from '../../channels/slack/deliver.js';

/**
 * Suggests goals typical for a child's age, grade and board, before any
 * report — docs/specs/10-goals-first.md. Queued on request only
 * (requestGoalSuggestions): the first time the goal setup page opens with
 * nothing to show, or when the parent asks for different goals.
 */
export const QUEUE = 'goal-suggestions.generate';

// A small call, but on the same model as goals; expiry must outlast the
// call so pg-boss doesn't retry an attempt that is still running.
const QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 10,
  expireInSeconds: 300,
};

export async function createGoalSuggestionsGenerateQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, QUEUE_OPTIONS);
  await boss.updateQueue(QUEUE, QUEUE_OPTIONS);
}

export interface GoalSuggestionsGenerateJobData {
  childId: string;
  requestId?: string;
}

const FAILURE_MESSAGE = 'We couldn’t suggest goals just now.';

export async function registerGoalSuggestionsGenerateWorker(boss: PgBoss): Promise<void> {
  await boss.work(QUEUE, { localConcurrency: 2, includeMetadata: true }, async ([job]: JobWithMetadata<GoalSuggestionsGenerateJobData>[]) => {
    try {
      await generateGoalSuggestions(job.data);
    } catch (err) {
      // Only the attempt pg-boss won't retry is recorded, so the setup page
      // keeps waiting through retries that may still succeed.
      if (job.retryCount >= job.retryLimit) {
        const { data: child } = await serviceClient()
          .from('children')
          .update({ goal_suggestions_error: FAILURE_MESSAGE })
          .eq('id', job.data.childId)
          .select('family_id')
          .maybeSingle();
        if (child) await notifySuggestionsIfSlack(child.family_id as string, job.data.childId, { failed: true });
      }
      throw err;
    }
  });
}

export async function generateGoalSuggestions(data: GoalSuggestionsGenerateJobData): Promise<void> {
  const { childId, requestId } = data;

  const { data: child, error } = await serviceClient()
    .from('children')
    .select('id, family_id, dob, grade, board, city')
    .eq('id', childId)
    .single();
  if (error || !child) throw new Error(`child ${childId} not found: ${error?.message ?? 'no row'}`);

  const [constraints, excludeTitles] = await Promise.all([getFamilyConstraints(child.family_id), getSuggestedTitles(childId)]);

  const result = await runGoalSuggestions(
    {
      childAgeMonths: ageMonthsFromDob(child.dob),
      grade: child.grade,
      board: child.board ?? null,
      city: child.city ?? null,
      preferences: constraints.otherConstraints,
      excludeTitles,
    },
    child.family_id,
    requestId,
  );

  if (!result.ok) {
    if (result.error.code === 'PROVIDER_ERROR' && result.error.retryable) {
      throw new Error(`provider error ${result.error.status}, retrying`);
    }
    throw new Error(`goal suggestions failed for child ${childId}: ${JSON.stringify(result.error)}`);
  }
  if (result.value.length === 0) throw new Error(`goal suggestions for child ${childId} came back empty`);

  await replaceSuggestions(child.family_id, childId, result.value);
  await notifySuggestionsIfSlack(child.family_id, childId);
}
