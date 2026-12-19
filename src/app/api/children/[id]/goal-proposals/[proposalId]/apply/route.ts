import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../../lib/db/server';
import { serviceClient } from '../../../../../../../lib/db/clients';
import { assertConsent } from '../../../../../../../server/consent/assert';
import { ConsentError } from '../../../../../../../server/consent/policy';
import { enqueue } from '../../../../../../../server/queue/enqueue';
import { getOrCreateConversation } from '../../../../../../../server/db/conversations';
import { appendMessage } from '../../../../../../../server/db/messages';
import { getProposal, goalsSnapshot, decideProposal } from '../../../../../../../server/db/goal-proposals';
import { getGoals, getActiveCycles } from '../../../../../../../server/db/goals';
import { placeholderMessage } from '../../../../../../../server/chat/background-jobs';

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

  const proposal = await getProposal(proposalId);
  if (!proposal || proposal.childId !== childId) return NextResponse.json({ error: 'That preview was not found.' }, { status: 404 });
  if (proposal.status !== 'pending') {
    return NextResponse.json({ error: 'That preview has already been used or replaced by a newer one.' }, { status: 409 });
  }

  try {
    await assertConsent(serviceClient(), childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) return NextResponse.json({ error: 'No live consent to change goals for this child.', reason: err.reason }, { status: 403 });
    throw err;
  }

  // Checked here too (the job checks again) so a stale preview is refused
  // where the parent tapped, not a minute later.
  const [goals, running] = await Promise.all([getGoals(childId, { statuses: ['active'] }), getActiveCycles(childId)]);
  if (goalsSnapshot(goals, running) !== proposal.snapshot) {
    await decideProposal(proposalId, 'superseded');
    return NextResponse.json({ error: 'Your goals have changed since this preview — ask again and I’ll work it out from the goals as they are now.' }, { status: 409 });
  }

  const jobId = await enqueue(
    'goals.generate',
    { childId, requestId: crypto.randomUUID(), applyProposalId: proposalId },
    { singletonKey: `goals:${childId}` },
  );
  if (!jobId) return NextResponse.json({ error: 'Goals for this child are already being updated.' }, { status: 409 });

  const conversation = await getOrCreateConversation(childId, child.family_id);
  const userMessage = await appendMessage({ conversationId: conversation.id, familyId: child.family_id, role: 'user', content: 'Apply these changes' });
  const assistantMessage = await appendMessage({ conversationId: conversation.id, familyId: child.family_id, role: 'assistant', ...placeholderMessage('goals', child.first_name) });

  // Returned so the thread shows them at once, without waiting on realtime.
  return NextResponse.json({ status: 'queued', userMessage, assistantMessage }, { status: 202 });
}
