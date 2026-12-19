import type { PgBoss, JobWithMetadata } from 'pg-boss';
import { runGoals, type GoalsGoal, type GoalsOutput } from '../../pipeline/goals.js';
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
import { createGoalSet, saveGoals, getGoals, getActiveCycles, updateGoal, addGoalActivities, completeCycle, type Goal, type GoalCycle, type GoalStatus } from '../../db/goals.js';
import { rescheduleGoals } from '../../db/goal-schedule.js';
import type { FindingArea } from '../../../lib/finding-areas.js';
import { weeklyCapacity, maxActiveGoals, type WeeklyCapacity } from '../../goals/capacity.js';
import { fitGoalChanges, summarizeGoalChanges, hasChanges } from '../../goals/goal-changes.js';
import { createProposal, getProposal, decideProposal, goalsSnapshot } from '../../db/goal-proposals.js';
import { markSuggestionsChosen } from '../../db/goal-suggestions.js';
import { goalEvidence } from '../../goals/goal-evidence.js';
import { postJobResult } from '../../chat/background-jobs.js';
import { buildGoalsSummaryForChat, buildGoalsUpdateSummaryForChat, buildGoalsProposalForChat, goalsNextActions } from '../../chat/summarize.js';

/**
 * Builds a child's long-term goals and their activity banks — flow 1 of
 * docs/specs/09-goals-and-cycles.md, create mode. Only ever queued on
 * request (requestGoalsGeneration), never automatically. Update mode (a new
 * report or "update goals" for a child who already has goals) and starting
 * each goal's first cycle come in later build steps; until then a child who
 * already has goals is left alone.
 *
 * Chosen mode (docs/specs/10-goals-first.md): goal setup passes the goals the
 * parent picked — suggestions and their own — and exactly those are set,
 * with or without a report.
 *
 * Previewed changes (migration 0025): when the child already has goals, the
 * result isn't saved. It's stored as a pending proposal and chat shows what
 * would change; "Apply these changes" queues this job again with
 * applyProposalId, which saves the stored result with no model call.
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
  /** Goals the parent picked on goal setup (docs/specs/10-goals-first.md) — set exactly these. */
  chosenGoals?: ChosenGoal[];
  /** Save a previewed proposal the parent applied (migration 0025) — no model call. */
  applyProposalId?: string;
}

/** A goal picked on goal setup: a ticked suggestion (suggestionId set) or one the parent wrote. */
export interface ChosenGoal {
  title: string;
  area: FindingArea | null;
  suggestionId: string | null;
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

/** Replaces chat's "setting up goals" placeholder with the result, or posts it fresh (chat/background-jobs.ts). */
async function postToChat(childId: string, content: string, toolResults?: unknown): Promise<void> {
  await postJobResult(childId, 'goals', content, toolResults);
}

export async function generateGoals(data: GoalsGenerateJobData): Promise<void> {
  const { childId, requestId, parentRequest = null, chosenGoals = [] } = data;
  if (data.applyProposalId) return applyProposal(childId, data.applyProposalId);

  // Goals the child is working on or will work on — achieved and retired
  // ones are history. Any of these means update mode (spec 09, flow 5).
  const existing = await getGoals(childId, { statuses: ['active'] });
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

  if (findings.length === 0 && !constraints.otherConstraints && !parentRequest && existing.length === 0 && !chosenGoals.length) {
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
      chosenGoals: chosenGoals.map(c => ({ title: c.title, area: c.area, origin: c.suggestionId ? 'typical' : 'parent' })),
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

  const runningIds = new Set(running.map(c => c.goalId));

  // First goals: saved straight away — there's nothing of the parent's to lose.
  if (existing.length === 0) {
    await saveGoalChanges({ child, existing, running, capacity, output: result.value, meta: result.meta, findings, chosenGoals });
    return;
  }

  // The child already has goals: preview what would change and let the
  // parent decide (migration 0025). Nothing is saved here.
  const fitted = fitGoalChanges(result.value, existing, runningIds, capacity);
  const summary = summarizeGoalChanges(fitted, existing, runningIds);
  if (!hasChanges(summary)) {
    await postToChat(childId, 'The goals already cover that, so nothing needs to change.');
    return;
  }
  const proposal = await createProposal({
    familyId: child.familyId,
    childId,
    output: result.value,
    parentRequest,
    snapshot: goalsSnapshot(existing, running),
    modelDeployment: result.meta.modelDeployment,
    promptVersion: result.meta.promptVersion,
  });
  // actions: ChatThread's Apply / Keep buttons → /api/children/[id]/goal-proposals/[proposalId]/...
  await postToChat(childId, buildGoalsProposalForChat(child.firstName, summary), {
    actions: ['apply_goal_changes', 'keep_goals'],
    proposalId: proposal.id,
  });
}

const STALE_MESSAGE =
  'Your goals have changed since that preview, so I haven’t applied it — nothing changed. Ask me again and I’ll work it out from the goals as they are now.';

/** "Apply these changes": saves a pending proposal as it is — no model call — if the goals haven't moved since. */
async function applyProposal(childId: string, proposalId: string): Promise<void> {
  const proposal = await getProposal(proposalId);
  if (!proposal || proposal.childId !== childId || proposal.status !== 'pending') {
    await postToChat(childId, 'That preview has already been used or replaced — nothing changed.');
    return;
  }

  const existing = await getGoals(childId, { statuses: ['active'] });
  const running = await getActiveCycles(childId);
  if (goalsSnapshot(existing, running) !== proposal.snapshot) {
    await decideProposal(proposalId, 'superseded');
    await postToChat(childId, STALE_MESSAGE);
    return;
  }

  const child = await getChild(childId);
  const [findings, parentWeeklyMinutes] = await Promise.all([getFindingsForChat(childId), getParentWeeklyMinutes(child.familyId)]);
  const capacity = weeklyCapacity(ageMonthsFromDob(child.dob), parentWeeklyMinutes);

  await saveGoalChanges({
    child,
    existing,
    running,
    capacity,
    output: proposal.output,
    meta: { modelDeployment: proposal.modelDeployment, promptVersion: proposal.promptVersion },
    findings,
    chosenGoals: [],
  });
  // Marked last, so a failed save leaves it pending for pg-boss's retry.
  await decideProposal(proposalId, 'applied');
}

/** Saves the goals step's output — new goals, changed ones, retirements — then posts the result in chat. */
async function saveGoalChanges(input: {
  child: Awaited<ReturnType<typeof getChild>>;
  existing: Goal[];
  running: GoalCycle[];
  capacity: WeeklyCapacity;
  output: GoalsOutput;
  meta: { modelDeployment: string; promptVersion: string };
  findings: Awaited<ReturnType<typeof getFindingsForChat>>;
  chosenGoals: ChosenGoal[];
}): Promise<void> {
  const { child, existing, running, capacity, output, meta, findings, chosenGoals } = input;
  const childId = child.id;
  const runningByGoal = new Map(running.map(c => [c.goalId, c]));
  const { keep, retire: retired } = fitGoalChanges(output, existing, new Set(runningByGoal.keys()), capacity);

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
    modelDeployment: meta.modelDeployment,
    promptVersion: meta.promptVersion,
  });

  const added: Goal[] = [];
  const changed: string[] = [];
  for (const slot of keep) {
    const status: GoalStatus = 'active';
    if (slot.ref.kind === 'untouched') {
      if (slot.ref.goal.status !== status) await updateGoal(slot.ref.goal.id, { status });
      continue;
    }
    const g = slot.ref.goal;
    const current = g.existingGoalId ? existing.find(e => e.id === g.existingGoalId) : undefined;
    if (current) {
      // A goal changed to cover the parent's request keeps its progress but
      // takes the new success signal (and the request as its source).
      await updateGoal(current.id, {
        title: g.title,
        horizon: g.horizon,
        cycleDays: g.cycleDays,
        successSignal: g.successSignal,
        sourcePreference: g.sourcePreference ?? current.sourcePreference,
        status,
      });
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

  await markSuggestionsChosen(childId, chosenGoals.map(c => c.suggestionId).filter((id): id is string => id !== null));

  // Retiring a goal mid-cycle closes its cycle, and the schedule is rebuilt
  // without it.
  for (const g of retired) {
    await updateGoal(g.id, { status: 'retired' });
    const cycle = runningByGoal.get(g.id);
    if (cycle) await completeCycle(cycle.id, { activities: [], removedActivityIds: [], parentNotes: 'Goal retired', checkpointAnswer: null });
  }
  if (retired.some(g => runningByGoal.has(g.id))) await rescheduleGoals(childId);

  // actions: the next step while an active goal has no plan running. With
  // no report yet, uploading one comes first so the plan starts at the
  // child's level ("Upload school report", or "Build a plan without a
  // report"); with one, "Build a plan" (ChatThread → POST /api/children/[id]/cycles).
  const now = await getGoals(childId, { statuses: ['active'] });
  const needsPlan = now.some(g => !runningByGoal.has(g.id));
  const hasReport = findings.length > 0;
  const actions = goalsNextActions(needsPlan, hasReport);
  // nextStep: what chat's message box prompts for next (lib/chat-next-step.ts).
  const toolResults = { actions, nextStep: !needsPlan ? 'plan_ready' : hasReport ? 'build_plan' : 'upload_report' };

  // Developing areas with no goal (they didn't fit this week) — named in the
  // message so the parent knows they're not forgotten.
  const uncoveredAreas = goalEvidence(now, findings).uncoveredGrowthAreas;

  if (existing.length === 0) {
    await postToChat(childId, buildGoalsSummaryForChat(now, uncoveredAreas, { firstName: child.firstName, hasReport }), toolResults);
  } else {
    await postToChat(
      childId,
      buildGoalsUpdateSummaryForChat({ added, changedTitles: changed, retired, goals: now, planOffered: needsPlan, uncoveredAreas, hasReport, firstName: child.firstName }),
      toolResults,
    );
  }
}
