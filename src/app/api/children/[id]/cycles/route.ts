import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { requestCyclesStart } from '../../../../../server/pipeline/request-cycles-start';
import { getOrCreateConversation } from '../../../../../server/db/conversations';
import { appendMessage } from '../../../../../server/db/messages';
import { placeholderMessage } from '../../../../../server/chat/background-jobs';

export const runtime = 'nodejs';

/**
 * The parent asks for a plan built from their child's goals — the "Build a
 * plan" button under the goals message in chat, or on the Report & plan
 * tab. Starts the cycles.start job directly (no chat model call); the plan
 * summary is posted into chat when it's ready. See
 * docs/specs/09-goals-and-cycles.md, flow 2. `fromChat: true` records the
 * tap in the thread, as the goals route does.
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
  const result = await requestCyclesStart(childId);
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });

  if (body?.fromChat === true) {
    const conversation = await getOrCreateConversation(childId, child.family_id);
    const userMessage = await appendMessage({ conversationId: conversation.id, familyId: child.family_id, role: 'user', content: 'Build a plan' });
    const assistantMessage = await appendMessage({
      conversationId: conversation.id,
      familyId: child.family_id,
      role: 'assistant',
      // The plan job replaces this placeholder with the plan itself (chat/background-jobs.ts).
      ...placeholderMessage('plan', child.first_name),
    });
    // Returned so the thread shows them at once, without waiting on realtime.
    return NextResponse.json({ status: 'queued', userMessage, assistantMessage }, { status: 202 });
  }

  return NextResponse.json({ status: 'queued' }, { status: 202 });
}
