import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../../lib/db/server';
import { getOrCreateConversation } from '../../../../../../../server/db/conversations';
import { appendMessage } from '../../../../../../../server/db/messages';
import { getProposal, decideProposal } from '../../../../../../../server/db/goal-proposals';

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

  const proposal = await getProposal(proposalId);
  if (!proposal || proposal.childId !== childId) return NextResponse.json({ error: 'That preview was not found.' }, { status: 404 });
  // Already decided or replaced: the goals are untouched either way.
  await decideProposal(proposalId, 'discarded');

  const conversation = await getOrCreateConversation(childId, child.family_id);
  const userMessage = await appendMessage({ conversationId: conversation.id, familyId: child.family_id, role: 'user', content: 'Keep my current goals' });
  const assistantMessage = await appendMessage({
    conversationId: conversation.id,
    familyId: child.family_id,
    role: 'assistant',
    content: `Okay — ${child.first_name}’s goals stay exactly as they are. Tell me any time if you’d like to change them.`,
    status: 'complete',
  });

  // Returned so the thread shows them at once, without waiting on realtime.
  return NextResponse.json({ status: 'discarded', userMessage, assistantMessage });
}
