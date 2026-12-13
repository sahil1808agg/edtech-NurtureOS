import type { PgBoss, JobWithMetadata } from 'pg-boss';
import { runGoals } from '../../pipeline/goals.js';
import { resolveLocalActivities } from '../../pipeline/resolve-local-activities.js';
import {
  getChild,
  ageMonthsFromDob,
  getFamilyConstraints,
  getParentWeeklyMinutes,
  getResourceCandidates,
  getRemovedActivities,
} from '../../db/plans.js';
import { getFindingsForChat } from '../../db/findings.js';
import { childHasGoals, createGoalSet, saveGoals } from '../../db/goals.js';
import { getConversationByChild } from '../../db/conversations.js';
import { appendMessage } from '../../db/messages.js';
import { weeklyCapacity, maxActiveGoals, fitActiveGoals } from '../../goals/capacity.js';
import { buildGoalsSummaryForChat } from '../../chat/summarize.js';

/**
 * Builds a child's long-term goals and their activity banks — flow 1 of
 * docs/specs/09-goals-and-cycles.md, create mode. Only ever queued on
 * request (requestGoalsGeneration), never automatically. Update mode (a new
 * report or "update goals" for a child who already has goals) and starting
 * each goal's first cycle come in later build steps; until then a child who
 * already has goals is left alone.
 */
export const QUEUE = 'goals.generate';

// Same budget as plan.generate: a call this size has been observed past
// 120s, and an expiry shorter than the call makes pg-boss retry a still-
// running attempt and produce duplicates.
const QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 15,
  expireInSeconds: 600,
};

export async function createGoalsGenerateQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, QUEUE_OPTIONS);
  await boss.updateQueue(QUEUE, QUEUE_OPTIONS);
}

export interface GoalsGenerateJobData {
  childId: string;
  requestId?: string;
}

const GOALS_FAILURE_MESSAGE = 'We couldn’t set up goals just now. Nothing has changed — try again in a little while.';

export async function registerGoalsGenerateWorker(boss: PgBoss): Promise<void> {
  await boss.work(QUEUE, { localConcurrency: 2, includeMetadata: true }, async ([job]: JobWithMetadata<GoalsGenerateJobData>[]) => {
    try {
      await generateGoals(job.data);
    } catch (err) {
      // Only the attempt pg-boss won't retry tells the parent, so a retry
      // that later succeeds doesn't leave a failure message behind it.
      if (job.retryCount >= job.retryLimit) await postToChat(job.data.childId, GOALS_FAILURE_MESSAGE).catch(() => {});
      throw err;
    }
  });
}

async function postToChat(childId: string, content: string, toolResults?: unknown): Promise<void> {
  const conversation = await getConversationByChild(childId);
  if (!conversation) return;
  await appendMessage({ conversationId: conversation.id, familyId: conversation.familyId, role: 'assistant', content, status: 'complete', toolResults });
}

export async function generateGoals(data: GoalsGenerateJobData): Promise<void> {
  const { childId, requestId } = data;

  if (await childHasGoals(childId)) {
    console.warn(`[goals.generate] child ${childId} already has goals — update mode is not built yet, skipping`);
    return;
  }

  const child = await getChild(childId);
  const [findings, constraints, parentWeeklyMinutes, resourceCandidates, priorFailures] = await Promise.all([
    getFindingsForChat(childId),
    getFamilyConstraints(child.familyId),
    getParentWeeklyMinutes(child.familyId),
    getResourceCandidates(),
    getRemovedActivities(childId),
  ]);

  if (findings.length === 0 && !constraints.otherConstraints) {
    throw new Error(`no findings or preferences for child ${childId} — nothing to set goals from`);
  }

  const childAgeMonths = ageMonthsFromDob(child.dob);
  const capacity = weeklyCapacity(childAgeMonths, parentWeeklyMinutes);

  const result = await runGoals(
    {
      childAgeMonths,
      findings: findings.map(f => ({ id: f.id, kind: f.kind, area: f.area, statement: f.statement })),
      constraints: { weeklyMinutes: capacity.weeklyMinutes, otherConstraints: constraints.otherConstraints },
      maxActiveGoals: maxActiveGoals(capacity),
      resourceCandidates,
      priorFailures,
      hasLocation: (child.lat != null && child.lng != null) || !!(child.city || child.pincode),
    },
    child.familyId,
    requestId,
  );

  if (!result.ok) {
    if (result.error.code === 'PROVIDER_ERROR' && result.error.retryable) {
      throw new Error(`provider error ${result.error.status}, retrying`);
    }
    throw new Error(`goal generation failed for child ${childId}: ${JSON.stringify(result.error)}`);
  }

  // The model was told maxActiveGoals; this enforces it, and that every
  // active goal's share of the week still reaches its area's minimum dose.
  const goals = fitActiveGoals(result.value.goals, capacity);

  // Outings resolve to real nearby places (or fall back to home) the same
  // way plan activities do. The search phrase is kept on the activity so a
  // later cycle can look again.
  const resolved = await Promise.all(
    goals.map(async goal => {
      const activities = await resolveLocalActivities(goal.activities, child);
      return {
        ...goal,
        activities: activities.map((a, i) => ({
          ...a,
          localQuery: a.kind === 'local' ? goal.activities[i].localQuery : null,
        })),
      };
    }),
  );

  const goalSetId = await createGoalSet({
    familyId: child.familyId,
    childId,
    mode: 'create',
    modelDeployment: result.meta.modelDeployment,
    promptVersion: result.meta.promptVersion,
  });
  const saved = await saveGoals(goalSetId, child.familyId, childId, resolved);

  // actions: the "Build a plan" next step under the goals message (ChatThread → POST /api/children/[id]/cycles).
  await postToChat(childId, buildGoalsSummaryForChat(saved), { actions: ['build_plan'] });
}
