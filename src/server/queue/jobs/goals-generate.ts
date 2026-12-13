import type { PgBoss, JobWithMetadata } from 'pg-boss';
import { runGoals, type GoalsGoal } from '../../pipeline/goals.js';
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
import { createGoalSet, saveGoals, getGoals, getActiveCycles, updateGoal, addGoalActivities, completeCycle, type Goal, type GoalStatus } from '../../db/goals.js';
import { rescheduleGoals } from '../../db/goal-schedule.js';
import type { FindingArea } from '../../../lib/finding-areas.js';
import { getConversationByChild } from '../../db/conversations.js';
import { appendMessage } from '../../db/messages.js';
import { weeklyCapacity, maxActiveGoals, fitActiveGoals } from '../../goals/capacity.js';
import { buildGoalsSummaryForChat, buildGoalsUpdateSummaryForChat } from '../../chat/summarize.js';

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
  /** What the parent asked for in chat, in their words (e.g. "add a goal on physical fitness"). */
  parentRequest?: string | null;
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
  const { childId, requestId, parentRequest = null } = data;

  // Goals the child is working on or will work on — achieved and retired
  // ones are history. Any of these means update mode (spec 09, flow 5).
  const existing = await getGoals(childId, { statuses: ['active', 'upcoming'] });
  const running = existing.length ? await getActiveCycles(childId) : [];
  const runningByGoal = new Map(running.map(c => [c.goalId, c]));

  const child = await getChild(childId);
  const [findings, constraints, parentWeeklyMinutes, resourceCandidates, priorFailures] = await Promise.all([
    getFindingsForChat(childId),
    getFamilyConstraints(child.familyId),
    getParentWeeklyMinutes(child.familyId),
    getResourceCandidates(),
    getRemovedActivities(childId),
  ]);

  if (findings.length === 0 && !constraints.otherConstraints && !parentRequest && existing.length === 0) {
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
      existingGoals: existing.map(g => ({
        goalId: g.id,
        title: g.title,
        area: g.area,
        status: g.status,
        horizon: g.horizon,
        cycleDays: g.cycleDays,
        successSignal: g.successSignal,
        sourceFindingIds: g.sourceFindingIds,
        sourcePreference: g.sourcePreference,
        progressSummary: g.progressSummary,
        hasRunningCycle: runningByGoal.has(g.id),
        activityTitles: g.activities.map(a => a.title),
      })),
      parentRequest,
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

  const { retiredGoalIds } = result.value;
  const returned = new Set(result.value.goals.map(g => g.existingGoalId).filter(Boolean));
  const untouched = existing.filter(g => !returned.has(g.id) && !retiredGoalIds.includes(g.id));

  // Which goals are active: a goal mid-cycle stays active whatever the
  // model says (it's listed first so the limit counts it); then the model's
  // goals in its priority order; then existing goals it didn't mention.
  // fitActiveGoals enforces maxActiveGoals and each goal's minimum dose.
  type Slot = { area: FindingArea; status: string; ref: { kind: 'model'; goal: GoalsGoal } | { kind: 'untouched'; goal: Goal } };
  const runningFirst = (s: Slot) => (runningByGoal.has(s.ref.kind === 'model' ? s.ref.goal.existingGoalId ?? '' : s.ref.goal.id) ? 0 : 1);
  const slots: Slot[] = [
    ...result.value.goals.map(g => ({ area: g.area, status: g.status as string, ref: { kind: 'model' as const, goal: g } })),
    ...untouched.map(g => ({ area: g.area, status: g.status as string, ref: { kind: 'untouched' as const, goal: g } })),
  ]
    .map(s => (runningFirst(s) === 0 ? { ...s, status: 'active' } : s))
    .sort((a, b) => runningFirst(a) - runningFirst(b));
  const fitted = fitActiveGoals(slots, capacity).map(s => (runningFirst(s) === 0 ? { ...s, status: 'active' } : s));

  // Outings resolve to real nearby places (or fall back to home) the same
  // way plan activities do. The search phrase is kept on the activity so a
  // later cycle can look again.
  const resolveActivities = async (activities: GoalsGoal['activities']) =>
    (await resolveLocalActivities(activities, child)).map((a, i) => ({
      ...a,
      localQuery: a.kind === 'local' ? activities[i].localQuery : null,
    }));

  const goalSetId = await createGoalSet({
    familyId: child.familyId,
    childId,
    mode: existing.length ? 'update' : 'create',
    modelDeployment: result.meta.modelDeployment,
    promptVersion: result.meta.promptVersion,
  });

  const added: Goal[] = [];
  const changed: string[] = [];
  for (const slot of fitted) {
    const status = slot.status as GoalStatus;
    if (slot.ref.kind === 'untouched') {
      if (slot.ref.goal.status !== status) await updateGoal(slot.ref.goal.id, { status });
      continue;
    }
    const g = slot.ref.goal;
    const current = g.existingGoalId ? existing.find(e => e.id === g.existingGoalId) : undefined;
    if (current) {
      await updateGoal(current.id, { title: g.title, horizon: g.horizon, cycleDays: g.cycleDays, status });
      if (g.activities.length) {
        const topLevel = Math.max(0, ...current.activities.map(a => a.level));
        await addGoalActivities(current, (await resolveActivities(g.activities)).map((a, i) => ({ ...a, level: topLevel + i + 1 })));
      }
      if (current.title !== g.title || current.status !== status || g.activities.length) changed.push(g.title);
    } else {
      const firstPosition = Math.max(0, ...existing.map(e => e.position), ...added.map(a => a.position)) + 1;
      const [saved] = await saveGoals(goalSetId, child.familyId, childId, [{ ...g, status, activities: await resolveActivities(g.activities) }], firstPosition);
      added.push(saved);
    }
  }

  // Retiring a goal mid-cycle closes its cycle, and the schedule is rebuilt
  // without it.
  const retired = existing.filter(g => retiredGoalIds.includes(g.id));
  for (const g of retired) {
    await updateGoal(g.id, { status: 'retired' });
    const cycle = runningByGoal.get(g.id);
    if (cycle) await completeCycle(cycle.id, { activities: [], removedActivityIds: [], parentNotes: 'Goal retired', checkpointAnswer: null });
  }
  if (retired.some(g => runningByGoal.has(g.id))) await rescheduleGoals(childId);

  // actions: the "Build a plan" next step (ChatThread → POST /api/children/[id]/cycles)
  // — offered while an active goal has no plan running.
  const now = await getGoals(childId, { statuses: ['active', 'upcoming'] });
  const needsPlan = now.some(g => g.status === 'active' && !runningByGoal.has(g.id));
  const toolResults = needsPlan ? { actions: ['build_plan'] } : undefined;

  if (existing.length === 0) {
    await postToChat(childId, buildGoalsSummaryForChat(now), toolResults);
  } else {
    await postToChat(
      childId,
      buildGoalsUpdateSummaryForChat({ added, changedTitles: changed, retired, goals: now, planOffered: needsPlan }),
      toolResults,
    );
  }
}
