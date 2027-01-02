import { todayISODate } from './dates.js';
import type { ResourceLink, NearbyLink } from '../goals/activity-links.js';
import { getGoalScheduleForDay } from './goal-schedule.js';

// The day-by-day schedule behind Today (plan_activity_days). Since spec 14
// (docs/specs/14-remove-old-plans.md) every scheduled day belongs to a goal's
// cycle; the old-plan schedule is gone. Dates are plain calendar dates
// compared against the server's UTC date — no timezone concept exists
// anywhere in this schema.

export type DayStatus = 'todo' | 'done' | 'skipped';

// Re-exported so existing callers keep importing them from here.
export { todayISODate, addDays } from './dates.js';

/** One activity on a day's schedule — a goal activity from a running cycle. */
export interface ScheduledActivity {
  id: string;
  title: string;
  instructions: string;
  steps: string[];
  materials: string[];
  estimatedMinutes: number | null;
  kind: string;
  declined: boolean;
  completed: boolean;
  snoozedUntil: string | null;
  dayStatus: DayStatus;
  /** For a session skipped today: the day it was moved to, or null when no day that week had room. */
  movedTo?: string | null;
  /** The curated resource it uses, if any (activity-links.ts). */
  resource?: ResourceLink | null;
  /** For an outing: the nearby places found when it was made. */
  nearby?: NearbyLink[];
  /** Always "goal" now; kept because Today and Slack buttons carry it. */
  source?: 'goal';
}

export interface TodaySchedule {
  /** The first running cycle's id (empty when none is running). */
  planId: string;
  source: 'goals';
  /** Today's activities (not removed), including ones already ticked off today. */
  activities: ScheduledActivity[];
  /** First and last scheduled day across the running cycles, or null when nothing is scheduled. */
  startsOn: string | null;
  endsOn: string | null;
}

/**
 * What's on for a child on `date` (default today), from their goals' running
 * cycles. Removed activities are left out; done and skipped ones are kept
 * with their status so each surface decides whether to show them.
 */
export async function getScheduleForDay(childId: string, date = todayISODate()): Promise<TodaySchedule | null> {
  return getGoalScheduleForDay(childId, date);
}

/** Today's activities still to do — the chat context uses this. */
export async function getTodaysRemainingActivities(childId: string): Promise<ScheduledActivity[]> {
  const today = await getScheduleForDay(childId);
  return (today?.activities ?? []).filter(a => a.dayStatus === 'todo');
}
