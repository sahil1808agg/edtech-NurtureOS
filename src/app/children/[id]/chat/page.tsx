import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../../../../lib/db/server';
import { getOrCreateConversation } from '../../../../server/db/conversations';
import { listMessages } from '../../../../server/db/messages';
import { ChatThread } from './ChatThread';

export const dynamic = 'force-dynamic';

/**
 * Chat tab. Today's activities used to sit above the thread here; they now
 * have their own Today tab, so this is just the conversation. Runs full
 * width (see AppShell) — ChatThread constrains its own column and only
 * widens when the evidence panel is open.
 */
export default async function ChildChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) redirect('/signin');

  const { data: child } = await db
    .from('children')
    .select('id, family_id')
    .eq('id', id)
    .eq('family_id', user.familyId)
    .maybeSingle();

  if (!child) return <main><p className="text-sm">Child not found.</p></main>;

  const conversation = await getOrCreateConversation(child.id, child.family_id);
  // Every visit starts a fresh session: the thread opens empty and the model
  // only sees what's said from here on. Older messages stay stored and can be
  // pulled in with "Load earlier messages".
  const sessionStartedAt = new Date().toISOString();

  // Exception: a report still being processed carries into the new session
  // (its upload chip and "working on it" placeholder), so refreshing mid-
  // upload doesn't hide the result that's about to arrive.
  const recent = await listMessages(conversation.id, { limit: 20 });
  const pendingReportIds = new Set(recent.filter((m) => m.status === 'pending' && m.attachmentReportId).map((m) => m.attachmentReportId));
  const inFlight = recent.filter((m) => m.status === 'pending' || (m.attachmentReportId && pendingReportIds.has(m.attachmentReportId)));
  const earlier = await listMessages(conversation.id, { before: sessionStartedAt, limit: inFlight.length + 1 });

  return (
    <main>
      <ChatThread
        childId={child.id}
        conversationId={conversation.id}
        sessionStartedAt={sessionStartedAt}
        initialMessages={inFlight}
        initialHasEarlier={earlier.length > inFlight.length}
      />
    </main>
  );
}
