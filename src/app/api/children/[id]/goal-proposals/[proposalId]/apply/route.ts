import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../../lib/db/server';
import { applyGoalProposal } from '../../../../../../../server/chat/actions';

export const runtime = 'nodejs';

/**
 * "Apply these changes" under a goals preview in chat (migration 0025). Saves
 * the stored proposal through goals.generate with applyProposalId — no model
 * call. Refused if the proposal is no longer pending or the goals have
 * changed since it was made. Records the tap and a "working on it"
 * placeholder in the thread; the job replaces the placeholder with the result.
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

  const result = await applyGoalProposal({ childId, familyId: child.family_id, firstName: child.first_name, channel: 'app' }, proposalId);
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
  return NextResponse.json({ status: 'queued', userMessage: result.userMessage, assistantMessage: result.assistantMessage }, { status: 202 });
}
