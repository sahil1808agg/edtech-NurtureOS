import { getScheduleForDay, todayISODate, type ScheduledActivity } from '../../db/schedule.js';
import { postMessage, type SlackMessage } from './client.js';
import { todayCard } from './format.js';

/** Today's activities for a child as the Today tab shows them — from their goals' running cycles. */
export async function todaysActivities(childId: string, date = todayISODate()): Promise<ScheduledActivity[]> {
  const schedule = await getScheduleForDay(childId, date);
  return schedule?.activities ?? [];
}

export async function buildTodayCard(childId: string, firstName: string): Promise<SlackMessage> {
  const activities = await todaysActivities(childId);
  return todayCard({ childId, firstName, activities, appUrl: process.env.APP_URL });
}

export async function sendTodayCard(dmChannelId: string, childId: string, firstName: string): Promise<void> {
  await postMessage(dmChannelId, await buildTodayCard(childId, firstName));
}
