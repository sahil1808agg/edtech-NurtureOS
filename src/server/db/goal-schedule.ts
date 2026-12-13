import { serviceClient } from '../../lib/db/clients.js';
import { getActiveCycles, getGoals, removeGoalActivity, setCycleActivities, type GoalActivity } from './goals.js';
import { getChild, ageMonthsFromDob, getParentWeeklyMinutes } from './plans.js';
import { todayISODate } from './dates.js';
import type { DayStatus, ScheduledActivity, TodaySchedule } from './schedule.js';
import { weeklyCapacity, goalShareMinutes, cycleMinuteBounds } from '../goals/capacity.js';
import { fitCycle } from '../goals/cycle-fit.js';
import { scheduleCycles } from '../goals/schedule.js';

/**
 * Rebuilds a child's goal schedule (plan_activity_days rows with a
 * goal_activity_id, migration 0022) from `fromDate` on, for every running
 * cycle — run when a cycle starts and when an activity is removed. Days
 * already marked done or skipped are kept as they are and counted around;
 * only future "todo" rows are replaced. No model call (goals/schedule.ts).
 * Returns how many days-with-an-activity were scheduled.
 */
export async function rescheduleGoals(childId: string, fromDate = todayISODate()): Promise<number> {
  const admin = serviceClient();
  const [cycles, goals, child] = await Promise.all([getActiveCycles(childId), getGoals(childId), getChild(childId)]);

  const bank = new Map<string, GoalActivity>();
  for (const g of goals) for (const a of g.activities) if (a.status === 'active') bank.set(a.id, a);

  const { data: kept, error: keptError } = await admin
    .from('plan_activity_days')
    .select('goal_activity_id, day')
    .eq('child_id', childId)
    .not('goal_activity_id', 'is', null)
    .gte('day', fromDate)
    .neq('status', 'todo');
  if (keptError) throw new Error(`reading kept goal days for child ${childId}: ${keptError.message}`);

  const capacity = weeklyCapacity(ageMonthsFromDob(child.dob), await getParentWeeklyMinutes(child.familyId));
  const rows = scheduleCycles(
    cycles.map(c => ({
      cycleId: c.id,
      endDate: c.endDate,
      activities: c.activities
        .filter(a => bank.has(a.goalActivityId))
        .map(a => {
          const act = bank.get(a.goalActivityId)!;
          return { goalActivityId: act.id, kind: act.kind, estimatedMinutes: act.estimatedMinutes, timesPerWeek: a.timesPerWeek };
        }),
    })),
    fromDate,
    capacity,
    (kept ?? []).map(k => {
      const act = bank.get(k.goal_activity_id as string);
      return { goalActivityId: k.goal_activity_id as string, day: k.day as string, estimatedMinutes: act?.estimatedMinutes ?? null, kind: act?.kind ?? 'home' };
    }),
  );

  const { error: clearError } = await admin
    .from('plan_activity_days')
    .delete()
    .eq('child_id', childId)
    .not('goal_activity_id', 'is', null)
    .gte('day', fromDate)
    .eq('status', 'todo');
  if (clearError) throw new Error(`clearing goal schedule for child ${childId}: ${clearError.message}`);

  if (rows.length) {
    const { error } = await admin.from('plan_activity_days').insert(
      rows.map(r => ({ family_id: child.familyId, child_id: childId, cycle_id: r.cycleId, goal_activity_id: r.goalActivityId, day: r.day })),
    );
    if (error) throw new Error(`saving goal schedule for child ${childId}: ${error.message}`);
  }
  return rows.length;
}

/**
 * Today (or `date`) for a child on goals — the goals branch of
 * getScheduleForDay (db/schedule.ts), same shape as the old plan's so Today,
 * chat context and the digest read both the same way. With no running cycle
 * (goals set but no plan built yet, or every cycle finished) there's nothing
 * scheduled and startsOn/endsOn are null.
 */
export async function getGoalScheduleForDay(childId: string, date = todayISODate()): Promise<TodaySchedule> {
  const [cycles, goals] = await Promise.all([getActiveCycles(childId), getGoals(childId)]);
  if (cycles.length === 0) return { planId: '', source: 'goals', activities: [], startsOn: null, endsOn: null };

  const cycleIds = cycles.map(c => c.id);
  const { data: dayRows, error } = await serviceClient()
    .from('plan_activity_days')
    .select('goal_activity_id, status')
    .in('cycle_id', cycleIds)
    .eq('day', date);
  if (error) throw new Error(`reading goal schedule for child ${childId}: ${error.message}`);

  const bank = new Map<string, GoalActivity>();
  for (const g of goals) for (const a of g.activities) if (a.status === 'active') bank.set(a.id, a);

  const activities: ScheduledActivity[] = (dayRows ?? [])
    .filter(r => bank.has(r.goal_activity_id as string))
    .map(r => {
      const a = bank.get(r.goal_activity_id as string)!;
      return {
        id: a.id,
        title: a.title,
        instructions: a.instructions,
        steps: a.steps,
        materials: a.materials,
        estimatedMinutes: a.estimatedMinutes,
        kind: a.kind,
        declined: false,
        completed: false,
        snoozedUntil: null,
        source: 'goal' as const,
        dayStatus: r.status as DayStatus,
      };
    });

  return {
    planId: cycleIds[0],
    source: 'goals',
    activities,
    startsOn: cycles.reduce((min, c) => (c.startDate < min ? c.startDate : min), cycles[0].startDate),
    endsOn: cycles.reduce((max, c) => (c.endDate > max ? c.endDate : max), cycles[0].endDate),
  };
}

/** Done / Not today for one goal activity on one day. False when it isn't scheduled that day. */
export async function setGoalActivityDayStatus(goalActivityId: string, status: DayStatus, date = todayISODate()): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('plan_activity_days')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('goal_activity_id', goalActivityId)
    .eq('day', date)
    .select('id');
  if (error) throw new Error(`updating goal activity ${goalActivityId} for ${date}: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Removing an activity from a running cycle (spec 09, flow 5): the activity
 * leaves the bank for good (removeGoalActivity), the cycle is refilled from
 * the same goal's remaining activities to stay within its weekly-time bounds
 * (fitCycle), and the days from today are rescheduled. All in code — no
 * model call, no rebuild of the other goals.
 */
export async function removeGoalActivityAndRefill(goalActivityId: string): Promise<void> {
  const { data: row, error } = await serviceClient()
    .from('goal_activities')
    .select('goal_id, child_id')
    .eq('id', goalActivityId)
    .single();
  if (error || !row) throw new Error(`reading goal activity ${goalActivityId}: ${error?.message ?? 'not found'}`);

  await removeGoalActivity(goalActivityId);

  const [cycles, goals, child] = await Promise.all([getActiveCycles(row.child_id), getGoals(row.child_id), getChild(row.child_id)]);
  const cycle = cycles.find(c => c.goalId === row.goal_id);
  const goal = goals.find(g => g.id === row.goal_id);
  if (cycle && goal) {
    const capacity = weeklyCapacity(ageMonthsFromDob(child.dob), await getParentWeeklyMinutes(child.familyId));
    const share = goalShareMinutes(capacity, goals.filter(g => g.status === 'active').length);
    const kept = cycle.activities
      .filter(a => a.goalActivityId !== goalActivityId)
      .map(a => ({ activityId: a.goalActivityId, timesPerWeek: a.timesPerWeek }));
    const fitted = fitCycle(kept, goal.activities.filter(a => a.status === 'active'), cycleMinuteBounds(goal.area, share));
    await setCycleActivities(cycle, fitted.map(s => ({ goalActivityId: s.activityId, timesPerWeek: s.timesPerWeek })));
  }

  await rescheduleGoals(row.child_id);
}
