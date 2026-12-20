import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { getOrCreateConversation } from '../../../../../server/db/conversations';
import { listMessages, getMessagesByIds } from '../../../../../server/db/messages';

export const runtime = 'nodejs';

/** At most this many already-shown messages can be refreshed by id in one call. */
const MAX_IDS = 20;

/**
 * The current session of one child's chat thread — creates the conversation
 * on first call. See docs/specs/01-chat-thread.md. Each visit to the Chat tab
 * is a fresh session, and messages from earlier sessions are not served:
 *
 *   ?since=<session start>  required — the messages sent since then.
 *   &ids=<id,id,…>          optional — messages the thread already shows from
 *                           before its session (a report still being read,
 *                           carried in by the chat page), so their results
 *                           can arrive. Only ids in this conversation match.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: childId } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // Same ownership check as every other child-scoped route (e.g. src/app/api/reports/route.ts).
  const { data: child } = await db
    .from('children')
    .select('id, family_id')
    .eq('id', childId)
    .eq('family_id', user.familyId)
    .maybeSingle();

  if (!child) return NextResponse.json({ error: 'Child not found' }, { status: 404 });

  const url = new URL(request.url);
  const since = url.searchParams.get('since');
  if (!since || Number.isNaN(Date.parse(since))) {
    return NextResponse.json({ error: 'since must be the session start timestamp' }, { status: 400 });
  }
  const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, MAX_IDS);

  const conversation = await getOrCreateConversation(childId, child.family_id);
  const [sessionMessages, carried] = await Promise.all([
    // Slack DM messages share the conversation but not the thread (docs/specs/11-slack-channel.md).
    listMessages(conversation.id, { since, channel: 'app' }),
    getMessagesByIds(conversation.id, ids),
  ]);
  const seen = new Set(sessionMessages.map((m) => m.id));
  const messages = [...carried.filter((m) => !seen.has(m.id)), ...sessionMessages];

  return NextResponse.json({ conversation, messages });
}
