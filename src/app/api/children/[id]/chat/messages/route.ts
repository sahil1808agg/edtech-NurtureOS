import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../lib/db/server';
import { runChatTurn } from '../../../../../../server/chat/turn';

export const runtime = 'nodejs';

/**
 * One chat turn from the app thread. The turn itself (orchestrator, agent
 * hand-offs, background-job placeholders) is runChatTurn in
 * server/chat/turn.ts, shared with Slack (docs/specs/11-slack-channel.md).
 * See docs/specs/08-orchestrator-chat.md.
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
  const content = typeof body?.content === 'string' ? body.content.trim() : '';
  if (!content) return NextResponse.json({ error: 'content is required' }, { status: 400 });

  // The thread's session start (see the chat page) — only this visit's
  // messages are replayed to the model, so each visit starts fresh. Without
  // one, nothing earlier is replayed: earlier sessions are never read back.
  const since = typeof body?.since === 'string' && !Number.isNaN(Date.parse(body.since)) ? body.since : new Date().toISOString();

  const result = await runChatTurn({
    childId,
    familyId: child.family_id,
    childFirstName: child.first_name,
    profileId: user.id,
    content,
    since,
    channel: 'app',
  });

  if (!result.ok) return NextResponse.json({ userMessage: result.userMessage, error: result.error }, { status: 502 });
  return NextResponse.json({ userMessage: result.userMessage, assistantMessage: result.assistantMessage });
}
