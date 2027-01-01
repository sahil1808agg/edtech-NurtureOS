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
import { createGoalSet, saveGoals, getGoals, getActiveCycles } from '../../db/goals.js';
import type { FindingArea } from '../../../lib/finding-areas.js';
import { weeklyCapacity } from '../../goals/capacity.js';
import { fitNewGoals } from '../../goals/goal-changes.js';
import { getProposal, decideProposal } from '../../db/goal-proposals.js';
import { markSuggestionsChosen } from '../../db/goal-suggestions.js';
import { goalEvidence } from '../../goals/goal-evidence.js';
import { postJobResult } from '../../chat/background-jobs.js';
import { buildGoalsSummaryForChat, buildGoalsUpdateSummaryForChat, goalsNextActions } from '../../chat/summarize.js';

/**
 * Plans and saves the goals a parent chose — docs/specs/13-chosen-goals-only.md.
 * Goals come only from the parent: goal setup's "Set these goals", the Slack
 * Choose goals form, or chat's add_goal. The goals step plans each one
 * (horizon, cycle length, success signal, activity bank); report findings
 * only set where its activities start. The goals are added to the child's
 * current ones, which are never changed or retired here — only as many new
 * ones are saved as fit the week (fitNewGoals), and the message names any
 * that didn't.
 *
 * Old goal previews (migration 0025) are no longer made; a queued
 * applyProposalId job from before this change just tells the parent the
 * preview has expired.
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
  /** The goals to add: picked on goal setup or the Slack form, or chat's add_goal. */
  chosenGoals?: ChosenGoal[];
  /** Before spec 13: a goal preview the parent applied. Now only answered with "expired". */
  applyProposalId?: string;
}

/** A goal the parent chose: a ticked suggestion (suggestionId set) or one they wrote. */
export interface ChosenGoal {
  title: string;
  area: FindingArea | null;
  suggestionId: string | null;
}

const GOALS_FAILURE_MESSAGE = 'We couldn’t set up goals just now. Nothing has changed — try again in a little while.';

export const PREVIEW_EXPIRED_MESSAGE =
  'That preview has expired — nothing changed. Tell me which goal to add or drop and I’ll do it straight away.';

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

/** Replaces chat's "setting up goals" placeholder with the result, or posts it fresh (chat/background-jobs.ts). */
async function postToChat(childId: string, content: string, toolResults?: unknown): Promise<void> {
  await postJobResult(childId, 'goals', content, toolResults);
}

export async function generateGoals(data: GoalsGenerateJobData): Promise<void> {
  const { childId, requestId, chosenGoals = [] } = data;
  if (data.applyProposalId) return expireProposal(childId, data.applyProposalId);
  if (chosenGoals.length === 0) throw new Error(`no goals given for child ${childId}`);

  const existing = await getGoals(childId, { statuses: ['active'] });
  const running = existing.length ? await getActiveCycles(childId) : [];
  const runningGoalIds = new Set(running.map(c => c.goalId));

  const child = await getChild(childId);
  const [findings, constraints, parentWeeklyMinutes, resourceCandidates, priorFailures] = await Promise.all([
    getFindingsForChat(childId),
    getFamilyConstraints(child.familyId),
    getParentWeeklyMinutes(child.familyId),
    getResourceCandidates(),
    getRemovedActivities(childId),
  ]);

  const childAgeMonths = ageMonthsFromDob(child.dob);
  const capacity = weeklyCapacity(childAgeMonths, parentWeeklyMinutes);

  const result = await runGoals(
    {
      goals: chosenGoals.map(c => ({ title: c.title, area: c.area, origin: c.suggestionId ? 'typical' : 'parent' })),
      childAgeMonths,
      grade: child.grade,
      board: child.board,
      city: child.city,
      findings: findings.map(f => ({ id: f.id, kind: f.kind, area: f.area, statement: f.statement })),
      constraints: { weeklyMinutes: capacity.weeklyMinutes, otherConstraints: constraints.otherConstraints },
      existingActivityTitles: existing.flatMap(g => g.activities.map(a => a.title)),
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

  // Existing goals come first and are never retired to make room.
  const { fits, overLimit } = fitNewGoals(result.value.goals, existing, capacity);
  const notSet = { overLimit: overLimit.map(g => g.title), unplanned: result.value.unplanned };

  // Outings resolve to real nearby places (or fall back to home) the same
  // way plan activities do. The search phrase is kept on the activity so a
  // later cycle can look again.
  const resolveActivities = async (activities: GoalsGoal['activities']) =>
    (await resolveLocalActivities(activities, child)).map((a, i) => ({
      ...a,
      localQuery: a.kind === 'local' ? activities[i].localQuery : null,
    }));

  if (fits.length) {
    const goalSetId = await createGoalSet({
      familyId: child.familyId,
      childId,
      mode: existing.length ? 'update' : 'create',
      modelDeployment: result.meta.modelDeployment,
      promptVersion: result.meta.promptVersion,
    });
    const firstPosition = Math.max(0, ...existing.map(e => e.position)) + 1;
    const toSave = await Promise.all(fits.map(async g => ({ ...g, activities: await resolveActivities(g.activities) })));
    await saveGoals(goalSetId, child.familyId, childId, toSave, firstPosition);
  }

  const savedTitles = new Set(fits.map(g => g.title));
  await markSuggestionsChosen(
    childId,
    chosenGoals.filter(c => c.suggestionId !== null && savedTitles.has(c.title)).map(c => c.suggestionId as string),
  );

  // actions: the next step while an active goal has no plan running. With
  // no report yet, uploading one comes first so the plan starts at the
  // child's level ("Upload school report", or "Build a plan without a
  // report"); with one, "Build a plan" (ChatThread → POST /api/children/[id]/cycles).
  const now = await getGoals(childId, { statuses: ['active'] });
  const needsPlan = now.some(g => !runningGoalIds.has(g.id));
  const hasReport = findings.length > 0;
  const actions = goalsNextActions(needsPlan, hasReport);
  // nextStep: what chat's message box prompts for next (lib/chat-next-step.ts).
  const nextStep = now.length === 0 ? 'set_goals' : !needsPlan ? 'plan_ready' : hasReport ? 'build_plan' : 'upload_report';

  if (now.length === 0) {
    await postToChat(childId, GOALS_FAILURE_MESSAGE, { actions: ['set_goals'], nextStep });
    return;
  }
  if (existing.length === 0) {
    // Report areas with no goal — named so the parent can add one if they like.
    const uncoveredAreas = goalEvidence(now, findings).uncoveredGrowthAreas;
    await postToChat(childId, buildGoalsSummaryForChat(now, uncoveredAreas, { firstName: child.firstName, hasReport, notSet }), { actions, nextStep });
    return;
  }
  await postToChat(
    childId,
    buildGoalsUpdateSummaryForChat({ added: fits, goals: now, notSet, planOffered: needsPlan, hasReport, firstName: child.firstName }),
    { actions, nextStep },
  );
}

/** A goal preview applied from before spec 13 — previews are no longer saved, so it's closed and the parent asked again. */
async function expireProposal(childId: string, proposalId: string): Promise<void> {
  const proposal = await getProposal(proposalId);
  if (proposal && proposal.childId === childId && proposal.status === 'pending') await decideProposal(proposalId, 'superseded');
  await postToChat(childId, PREVIEW_EXPIRED_MESSAGE);
}
