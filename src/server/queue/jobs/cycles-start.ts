import type { PgBoss, JobWithMetadata } from 'pg-boss';
import { runCycles } from '../../pipeline/cycle.js';
import { getChild, ageMonthsFromDob, getFamilyConstraints, getParentWeeklyMinutes } from '../../db/plans.js';
import { getGoals, getActiveCycles, getLatestCycle, createCycle, type Goal } from '../../db/goals.js';
import { rescheduleGoals } from '../../db/goal-schedule.js';
import { todayISODate } from '../../db/schedule.js';
import { weeklyCapacity, goalShareMinutes, cycleMinuteBounds } from '../../goals/capacity.js';
import { fitCycle } from '../../goals/cycle-fit.js';
import { buildCyclesSummaryForChat } from '../../chat/summarize.js';
import { getFindingsForChat } from '../../db/findings.js';
import { goalEvidence } from '../../goals/goal-evidence.js';
import { postJobResult, postUnprompted } from '../../chat/background-jobs.js';

/**
 * Builds the plan from a child's goals: one cycle for every active goal that
 * isn't running one, then the day-by-day schedule — flows 2 and 3 of
 * docs/specs/09-goals-and-cycles.md. Only queued on request (the "Build a
 * plan" button, requestCyclesStart), never automatically. One model call
 * for all goals starting together; the weekly-time bounds and the days are
 * then settled in code. A rerun only starts cycles still missing, so a retry
 * after a partial failure doesn't double up.
 */
export const QUEUE = 'cycles.start';

const QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 15,
  expireInSeconds: 600,
};

export async function createCyclesStartQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, QUEUE_OPTIONS);
  await boss.updateQueue(QUEUE, QUEUE_OPTIONS);
}

export interface CyclesStartJobData {
  childId: string;
  requestId?: string;
  /**
   * Started by the cycle-end job (jobs/cycles-end.ts), not the parent: only
   * these goals (whose cycle just finished) get a new cycle, the result is
   * posted unprompted — app chat and Slack DM — after `intro` (what the
   * finished cycles came to), and nothing is said if there's nothing to start.
   */
  next?: { goalIds: string[]; intro: string };
}

const NEXT_CYCLE_FAILURE_MESSAGE =
  'I couldn’t plan the next cycle just now. Nothing is lost — tap **Build a plan** below to try again.';

const CYCLES_FAILURE_MESSAGE = 'We couldn’t build the plan just now. Your goals are unchanged — try again in a little while.';

export async function registerCyclesStartWorker(boss: PgBoss): Promise<void> {
  await boss.work(QUEUE, { localConcurrency: 2, includeMetadata: true }, async ([job]: JobWithMetadata<CyclesStartJobData>[]) => {
    try {
      await startCycles(job.data);
    } catch (err) {
      if (job.retryCount >= job.retryLimit) {
        const notify = job.data.next
          ? getChild(job.data.childId).then(c => postUnprompted(c.id, c.familyId, `${job.data.next!.intro}\n\n${NEXT_CYCLE_FAILURE_MESSAGE}`, { actions: ['build_plan'] }))
          : postToChat(job.data.childId, CYCLES_FAILURE_MESSAGE);
        await notify.catch(() => {});
      }
      throw err;
    }
  });
}

/** Replaces chat's "building the plan" placeholder with the result, or posts it fresh (chat/background-jobs.ts). */
async function postToChat(childId: string, content: string, toolResults?: unknown): Promise<void> {
  await postJobResult(childId, 'plan', content, toolResults);
}

/** Under the plan message: a way to Today, and chat's prompt moves to "happy with the plan?" (lib/chat-next-step.ts). */
const PLAN_READY_RESULTS = { actions: ['see_today'], nextStep: 'plan_ready' };

/** Goals that are active but have no running cycle — what a "Build a plan" request starts. */
export async function goalsNeedingCycles(childId: string): Promise<Goal[]> {
  const [goals, running] = await Promise.all([getGoals(childId, { statuses: ['active'] }), getActiveCycles(childId)]);
  const busy = new Set(running.map(c => c.goalId));
  return goals.filter(g => !busy.has(g.id) && g.activities.some(a => a.status === 'active'));
}

export async function startCycles(data: CyclesStartJobData): Promise<void> {
  const { childId, requestId, next } = data;
  const needing = await goalsNeedingCycles(childId);
  // From the cycle-end job: only the goals whose cycle just finished.
  const toStart = next ? needing.filter(g => next.goalIds.includes(g.id)) : needing;
  if (toStart.length === 0 && next) {
    console.warn(`[cycles.start] child ${childId}: none of the finished goals needs a new cycle — nothing to start`);
    return;
  }
  if (toStart.length === 0) {
    console.warn(`[cycles.start] child ${childId} has no active goal without a running cycle — nothing to start`);
    // Still answer chat's "building the plan" placeholder, or it would spin forever.
    await postToChat(childId, 'Every goal already has a plan running — nothing new to build. You can see it on the Today tab.', PLAN_READY_RESULTS);
    return;
  }

  const child = await getChild(childId);
  const [constraints, parentWeeklyMinutes, activeGoals, findings] = await Promise.all([
    getFamilyConstraints(child.familyId),
    getParentWeeklyMinutes(child.familyId),
    getGoals(childId, { statuses: ['active'] }),
    getFindingsForChat(childId),
  ]);
  // What the latest report says about each goal, matched by area — the plan
  // aims at the gaps and stretches from the strengths (docs/specs/10-goals-first.md §7).
  const evidence = goalEvidence(toStart, findings).byGoal;
  const childAgeMonths = ageMonthsFromDob(child.dob);
  const capacity = weeklyCapacity(childAgeMonths, parentWeeklyMinutes);
  const share = goalShareMinutes(capacity, activeGoals.length);

  const inputs = await Promise.all(
    toStart.map(async goal => {
      const previous = await getLatestCycle(goal.id);
      const bank = goal.activities.filter(a => a.status === 'active');
      return {
        goal,
        bank,
        bounds: cycleMinuteBounds(goal.area, share),
        cycleNo: (previous?.cycleNo ?? 0) + 1,
        previousOutcome:
          previous?.status === 'completed' && previous.outcome
            ? {
                focus: previous.focus,
                activities: previous.outcome.activities.map(({ title, scheduled, done, skipped }) => ({ title, scheduled, done, skipped })),
                parentNotes: previous.outcome.parentNotes,
                checkpointAnswer: previous.outcome.checkpointAnswer,
              }
            : null,
      };
    }),
  );

  const result = await runCycles(
    {
      childName: child.firstName,
      childAgeMonths,
      grade: child.grade,
      constraints: { otherConstraints: constraints.otherConstraints },
      goals: inputs.map(i => ({
        goalId: i.goal.id,
        title: i.goal.title,
        area: i.goal.area,
        successSignal: i.goal.successSignal,
        cycleDays: i.goal.cycleDays,
        cycleNo: i.cycleNo,
        previousOutcome: i.previousOutcome,
        bank: i.bank.map(a => ({ id: a.id, level: a.level, kind: a.kind, title: a.title, instructions: a.instructions, estimatedMinutes: a.estimatedMinutes })),
        minutesPerWeek: i.bounds,
        findings: [...(evidence.get(i.goal.id)?.growth ?? []), ...(evidence.get(i.goal.id)?.strengths ?? [])].map(f => ({ kind: f.kind, statement: f.statement })),
      })),
    },
    child.familyId,
    requestId,
  );

  if (!result.ok) {
    if (result.error.code === 'PROVIDER_ERROR' && result.error.retryable) {
      throw new Error(`provider error ${result.error.status}, retrying`);
    }
    throw new Error(`cycle planning failed for child ${childId}: ${JSON.stringify(result.error)}`);
  }

  // A goal the model skipped still gets a cycle: its goal as the focus and
  // fitCycle's pick from the bottom of its bank. Outside activities run as
  // often as the cycle says — there's no weekly limit on them across goals.
  const plans = inputs.map(i => result.value.cycles.find(c => c.goalId === i.goal.id));
  const fittedAll = inputs.map((i, n) => fitCycle(plans[n]?.activities ?? [], i.bank, i.bounds));

  const startDate = todayISODate();
  const started = [];
  for (const [n, i] of inputs.entries()) {
    const plan = plans[n];
    const activities = fittedAll[n].map(s => ({ goalActivityId: s.activityId, timesPerWeek: s.timesPerWeek }));
    const cycle = await createCycle({
      goal: i.goal,
      startDate,
      focus: plan?.focus ?? i.goal.title,
      checkpoint: plan?.checkpoint ?? i.goal.successSignal,
      activities,
      modelDeployment: result.meta.modelDeployment,
      promptVersion: result.meta.promptVersion,
    });
    started.push({ goal: i.goal, cycle, bank: i.bank });
  }

  await rescheduleGoals(childId, startDate);

  const summary = buildCyclesSummaryForChat(
    started.map(({ goal, cycle, bank }) => ({
      goalTitle: goal.title,
      area: goal.area,
      startDate: cycle.startDate,
      endDate: cycle.endDate,
      focus: cycle.focus,
      checkpoint: cycle.checkpoint,
      activities: cycle.activities.map(a => {
        const act = bank.find(b => b.id === a.goalActivityId)!;
        return { title: act.title, timesPerWeek: a.timesPerWeek, kind: act.kind };
      }),
    })),
  );

  // Nobody asked just now (the cycle-end job started it): post it to the
  // parent, in the app and on Slack, after what the finished cycles came to.
  if (next) {
    await postUnprompted(childId, child.familyId, `${next.intro}\n\nHere’s what comes next, built on how it went:\n\n${summary}`, PLAN_READY_RESULTS);
    return;
  }
  await postToChat(childId, summary, PLAN_READY_RESULTS);
}
