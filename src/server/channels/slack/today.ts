import { getScheduleForDay, todayISODate, type ScheduledActivity } from '../../db/schedule.js';
import { getCurrentPlan } from '../../db/plans.js';
import { postMessage, type SlackMessage } from './client.js';
import { todayCard } from './format.js';

/**
 * Today's activities for a child as the Today tab shows them — a child on
 * goals from their running cycles; otherwise the old plan's schedule, but
 * only once that plan is approved (getScheduleForDay leaves that check to
 * its callers, as the daily digest does).
 */
export async function todaysActivities(childId: string, date = todayISODate()): Promise<ScheduledActivity[]> {
  const schedule = await getScheduleForDay(childId, date);
  if (!schedule) return [];
  if (schedule.source === 'plan') {
    const plan = await getCurrentPlan(childId);
    if (plan?.status !== 'approved' && plan?.status !== 'published') return [];
  }
  return schedule.activities;
}

export async function buildTodayCard(childId: string, firstName: string): Promise<SlackMessage> {
  const activities = await todaysActivities(childId);
  return todayCard({ childId, firstName, activities, appUrl: process.env.APP_URL });
}

export async function sendTodayCard(dmChannelId: string, childId: string, firstName: string): Promise<void> {
  await postMessage(dmChannelId, await buildTodayCard(childId, firstName));
}
