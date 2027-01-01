import type { PgBoss } from 'pg-boss';
import { getChild } from '../../db/plans.js';
import { getGoals, getCyclesEndingOn, getCyclesEndedBefore, markCheckpointAsked, getCycleDays, completeCycle, type Goal, type GoalCycle } from '../../db/goals.js';
import { todayISODate } from '../../db/dates.js';
import { buildCycleOutcome, sessionTotals } from '../../goals/cycle-outcome.js';
import { postUnprompted } from '../../chat/background-jobs.js';
import { buildCheckpointQuestionForChat, buildCyclesFinishedForChat } from '../../chat/summarize.js';
import { QUEUE as CYCLES_START_QUEUE, type CyclesStartJobData } from './cycles-start.js';

/**
 * The daily cycle-end job — docs/specs/09-goals-and-cycles.md, flow 4
 * (revised 2027-01-01). Runs at 07:00 IST, before the Slack morning card.
 * All in code; the only model call is the next cycle, in cycles.start.
 *
 * 1. A cycle whose last day is today: ask its checkpoint question, with
 *    Yes / Partly / Not yet buttons, in the app chat and the Slack DM. Once
 *    per cycle (checkpoint_asked_at).
 * 2. A cycle whose last day has passed: close it with its outcome — sessions
 *    scheduled / done / skipped per activity, removed activities, the
 *    checkpoint answer.
 * 3. Start the next cycle for just those goals, automatically, via
 *    cycles.start — which posts what the finished cycles came to and the new
 *    cycles, unprompted.
 *
 * Fan-out like the daily digest: one child's failure is logged and doesn't
 * stop the rest; tomorrow's run picks up anything left, because a cycle
 * stays active (and in the work list) until it's closed.
 */
export const QUEUE = 'cycles.end';

export async function createCyclesEndQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, { retryLimit: 2, retryDelay: 60, expireInSeconds: 600 });
}

export async function registerCyclesEndWorker(boss: PgBoss): Promise<void> {
  await boss.work(QUEUE, { localConcurrency: 1 }, async () => {
    await runCyclesEnd(todayISODate(), (data, key) => boss.send(CYCLES_START_QUEUE, data, { singletonKey: key }));
  });
}

type QueueNextCycles = (data: CyclesStartJobData, singletonKey: string) => Promise<string | null>;

export async function runCyclesEnd(today: string, queueNext: QueueNextCycles): Promise<{ asked: number; closed: number }> {
  let asked = 0;
  let closed = 0;

  for (const [childId, cycles] of byChild(await getCyclesEndingOn(today))) {
    try {
      asked += await askCheckpoints(childId, cycles);
    } catch (err) {
      console.error(`[cycles.end] asking checkpoints for child ${childId} failed:`, err);
    }
  }

  for (const [childId, cycles] of byChild(await getCyclesEndedBefore(today))) {
    try {
      closed += await closeAndStartNext(childId, cycles, queueNext);
    } catch (err) {
      console.error(`[cycles.end] closing cycles for child ${childId} failed:`, err);
    }
  }

  return { asked, closed };
}

function byChild(cycles: GoalCycle[]): Map<string, GoalCycle[]> {
  const out = new Map<string, GoalCycle[]>();
  for (const c of cycles) out.set(c.childId, [...(out.get(c.childId) ?? []), c]);
  return out;
}

/** One question per cycle ending today, each with its own buttons (the app keeps each unanswered one's buttons). */
async function askCheckpoints(childId: string, cycles: GoalCycle[]): Promise<number> {
  const goals = await getGoals(childId, { statuses: ['active'] });
  let asked = 0;
  for (const cycle of cycles) {
    const goal = goals.find(g => g.id === cycle.goalId);
    if (!goal) continue;
    // Claimed before posting, so a second run the same day can't ask again.
    if (!(await markCheckpointAsked(cycle.id))) continue;
    await postUnprompted(
      childId,
      cycle.familyId,
      buildCheckpointQuestionForChat({ area: goal.area, goalTitle: goal.title, focus: cycle.focus, checkpoint: cycle.checkpoint }),
      { actions: ['checkpoint_yes', 'checkpoint_partly', 'checkpoint_not_yet'], cycleId: cycle.id },
    );
    asked += 1;
  }
  return asked;
}

/** Closes each ended cycle with its outcome, then queues the next cycle for the goals still active. */
async function closeAndStartNext(childId: string, cycles: GoalCycle[], queueNext: QueueNextCycles): Promise<number> {
  const goals = await getGoals(childId);
  const finished: Array<{ goal: Goal; done: number; scheduled: number }> = [];

  for (const cycle of cycles) {
    const goal = goals.find(g => g.id === cycle.goalId);
    const outcome = buildCycleOutcome({
      cycleActivityIds: cycle.activities.map(a => a.goalActivityId),
      bank: (goal?.activities ?? []).map(a => ({ id: a.id, title: a.title, status: a.status })),
      days: await getCycleDays(cycle.id),
      checkpointAnswer: cycle.checkpointAnswer,
    });
    if (!(await completeCycle(cycle.id, outcome))) continue;
    if (goal?.status === 'active') finished.push({ goal, ...sessionTotals(outcome) });
  }

  if (finished.length === 0) return cycles.length;

  const child = await getChild(childId);
  const intro = buildCyclesFinishedForChat(
    child.firstName,
    finished.map(f => ({ area: f.goal.area, goalTitle: f.goal.title, done: f.done, scheduled: f.scheduled })),
  );
  const jobId = await queueNext({ childId, requestId: crypto.randomUUID(), next: { goalIds: finished.map(f => f.goal.id), intro } }, `cycles:${childId}`);
  if (!jobId) {
    // A plan is already being built for this child; it may not include these goals, so say how to get them going.
    await postUnprompted(childId, child.familyId, `${intro}\n\nTap **Build a plan** below to plan the next cycle.`, { actions: ['build_plan'] });
  }
  return cycles.length;
}
