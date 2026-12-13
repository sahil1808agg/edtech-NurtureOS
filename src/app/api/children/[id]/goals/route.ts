import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { requestGoalsGeneration } from '../../../../../server/pipeline/request-goals-generation';
import { getOrCreateConversation } from '../../../../../server/db/conversations';
import { appendMessage } from '../../../../../server/db/messages';

export const runtime = 'nodejs';

/**
 * The parent asks for long-term goals — from the "Set long-term goals"
 * button under the findings message in chat, or on the Report & plan tab.
 * Starts the goals.generate job directly (no chat model call); the goals
 * summary is posted into chat when it's ready. See
 * docs/specs/09-goals-and-cycles.md, flow 1.
 *
 * `fromChat: true` also records the tap in the thread — the parent's choice
 * as their own message plus a short acknowledgement — so the conversation
 * reads naturally and the button (shown only under the latest message)
 * goes away.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: childId } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: child } = await db
    .from('children')
    .select('id, family_id')
    .eq('id', childId)
    .eq('family_id', user.familyId)
    .maybeSingle();

  if (!child) return NextResponse.json({ error: 'Child not found' }, { status: 404 });

  const body = await request.json().catch(() => null);
  // A child who already has goals gets them updated from the latest
  // findings rather than refused — a new report's findings message (or an
  // older "Set long-term goals" button) lands here once goals exist.
  const result = await requestGoalsGeneration(childId, {
    allowUpdate: true,
    parentRequest: 'Update the goals to reflect the latest report.',
  });
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });

  if (body?.fromChat === true) {
    const updating = result.mode === 'update';
    const conversation = await getOrCreateConversation(childId, child.family_id);
    await appendMessage({
      conversationId: conversation.id,
      familyId: child.family_id,
      role: 'user',
      content: updating ? 'Update goals from this report' : 'Set long-term goals',
    });
    await appendMessage({
      conversationId: conversation.id,
      familyId: child.family_id,
      role: 'assistant',
      content: updating
        ? "On it — I'm updating the goals from the latest report, keeping what still fits. They'll appear here in a minute or two."
        : "On it — I'm turning these findings into long-term goals. They'll appear here in a minute or two.",
    });
  }

  return NextResponse.json({ status: 'queued' }, { status: 202 });
}
