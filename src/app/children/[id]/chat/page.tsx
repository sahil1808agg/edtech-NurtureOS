import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../../../../lib/db/server';
import { getOrCreateConversation } from '../../../../server/db/conversations';
import { listMessages } from '../../../../server/db/messages';
import { ChatThread } from './ChatThread';
import { loadChildJourney } from '../journey';
import { getFindingsForChat } from '../../../../server/db/findings';
import { chatNextStep } from '../../../../lib/chat-next-step';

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
    .select('id, family_id, first_name')
    .eq('id', id)
    .eq('family_id', user.familyId)
    .maybeSingle();

  if (!child) return <main><p className="text-sm">Child not found.</p></main>;

  const conversation = await getOrCreateConversation(child.id, child.family_id);
  // Every visit starts a fresh session: the thread opens empty and the model
  // only sees what's said from here on. Messages from earlier sessions stay
  // stored but are not shown or served again (api/children/[id]/chat).
  const sessionStartedAt = new Date().toISOString();

  // Exception: a report still being processed carries into the new session
  // (its upload chip and "working on it" placeholder), so refreshing mid-
  // upload doesn't hide the result that's about to arrive.
  const recent = await listMessages(conversation.id, { limit: 20, channel: 'app' });
  const pendingReportIds = new Set(recent.filter((m) => m.status === 'pending' && m.attachmentReportId).map((m) => m.attachmentReportId));
  const inFlight = recent.filter((m) => m.status === 'pending' || (m.attachmentReportId && pendingReportIds.has(m.attachmentReportId)));

  // What the parent can do next — the message box's placeholder and the
  // examples shown while the session is empty (lib/chat-next-step.ts).
  const [journey, findings] = await Promise.all([loadChildJourney(db, child.id, child.family_id), getFindingsForChat(child.id)]);
  const nextStep = chatNextStep({
    hasGoals: journey.hasGoals,
    hasReportFindings: findings.length > 0,
    reportInProgress: journey.reportInProgress,
    hasActivePlan: journey.hasActiveCycles,
  });

  return (
    <main>
      <ChatThread
        childId={child.id}
        childFirstName={child.first_name}
        conversationId={conversation.id}
        sessionStartedAt={sessionStartedAt}
        initialMessages={inFlight}
        initialNextStep={nextStep}
      />
    </main>
  );
}
