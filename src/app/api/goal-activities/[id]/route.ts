import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../lib/db/server';
import { setGoalActivityDayStatus, removeGoalActivityAndRefill } from '../../../../server/db/goal-schedule';
import type { DayStatus } from '../../../../server/db/schedule';

export const runtime = 'nodejs';

/**
 * Done / Not today / Remove for an activity from a goal's cycle — the goals
 * counterpart of /api/plan-activities/[id] (docs/specs/09-goals-and-cycles.md).
 *
 * `today: 'done' | 'skipped' | 'todo'` acts on today's entry only.
 * `removed: true` takes the activity out of its goal for good, refills that
 * goal's cycle from its other activities and reschedules — in code, without
 * rebuilding the plan (the old plan's Remove regenerated everything).
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: activityId } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // RLS lets a parent read only their own family's goal activities.
  const { data: activity } = await db
    .from('goal_activities')
    .select('id, family_id, status')
    .eq('id', activityId)
    .maybeSingle();
  if (!activity || activity.family_id !== user.familyId) {
    return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const today: DayStatus | undefined = ['done', 'skipped', 'todo'].includes(body?.today) ? body.today : undefined;
  const removed = body?.removed === true;
  if (today === undefined && !removed) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });

  if (today !== undefined && !(await setGoalActivityDayStatus(activityId, today))) {
    return NextResponse.json({ error: 'This activity isn’t scheduled for today.' }, { status: 409 });
  }

  if (removed && activity.status !== 'removed') await removeGoalActivityAndRefill(activityId);

  return NextResponse.json({ ok: true });
}
