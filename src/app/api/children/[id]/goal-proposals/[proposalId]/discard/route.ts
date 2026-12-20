import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../../lib/db/server';
import { keepGoals } from '../../../../../../../server/chat/actions';

export const runtime = 'nodejs';

/**
 * "Keep my current goals" under a goals preview in chat (migration 0025).
 * Discards the proposal — nothing about the goals changes — and records the
 * choice in the thread.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string; proposalId: string }> }) {
  const { id: childId, proposalId } = await params;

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

  const result = await keepGoals({ childId, familyId: child.family_id, firstName: child.first_name, channel: 'app' }, proposalId);
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
  return NextResponse.json({ status: 'discarded', userMessage: result.userMessage, assistantMessage: result.assistantMessage });
}
