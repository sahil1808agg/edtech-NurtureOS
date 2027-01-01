import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { requestGoalsGeneration } from '../../../../../server/pipeline/request-goals-generation';
import { parseChosen } from '../../../../../server/goals/chosen';

export const runtime = 'nodejs';

/**
 * Goal setup's "Set these goals" (docs/specs/10-goals-first.md): starts the
 * goals.generate job with exactly the goals the parent picked — suggestions
 * and their own. Goals come only from the parent now
 * (docs/specs/13-chosen-goals-only.md), so this is the only body accepted;
 * the old report-based "Set long-term goals" / "Update goals from this
 * report" paths are gone. The goals summary is posted into chat when ready.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: childId } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: child } = await db
    .from('children')
    .select('id, family_id, first_name')
    .eq('id', childId)
    .eq('family_id', user.familyId)
    .maybeSingle();

  if (!child) return NextResponse.json({ error: 'Child not found' }, { status: 404 });

  const body = await request.json().catch(() => null);

  const chosen = await parseChosen(childId, Array.isArray(body?.chosen) ? body.chosen : []);
  if (typeof chosen === 'string') return NextResponse.json({ error: chosen }, { status: 400 });
  const result = await requestGoalsGeneration(childId, { chosenGoals: chosen });
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
  return NextResponse.json({ status: 'queued' }, { status: 202 });
}
