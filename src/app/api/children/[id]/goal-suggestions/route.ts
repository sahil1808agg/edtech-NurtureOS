import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { requestGoalSuggestions } from '../../../../../server/pipeline/request-goal-suggestions';

export const runtime = 'nodejs';

/**
 * Suggest goals typical for the child's age, grade and board — goal setup's
 * first visit, "Suggest different goals" and "Try again"
 * (docs/specs/10-goals-first.md). Starts the goal-suggestions.generate job;
 * the page refreshes itself until they're saved.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: childId } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: child } = await db.from('children').select('id').eq('id', childId).eq('family_id', user.familyId).maybeSingle();
  if (!child) return NextResponse.json({ error: 'Child not found' }, { status: 404 });

  const result = await requestGoalSuggestions(childId);
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
  return NextResponse.json({ status: 'queued' }, { status: 202 });
}
