import { serviceClient } from '../../../lib/db/clients.js';
import { updateMessage as updateStoredMessage, type ChatMessageRow } from '../../db/messages.js';
import { getSlackLinksForFamily, listFamilyChildren } from '../../db/channel-links.js';
import { postMessage, updateMessage, slackConfigured } from './client.js';
import { chatMessage, suggestionsReadyMessage } from './format.js';
import { getGoals } from '../../db/goals.js';

/**
 * Puts a stored chat message into the parent's Slack DM: edits the Slack
 * message it was first posted as (a "working on it" placeholder turning into
 * its result), or posts it fresh and records where. Used for replies as they
 * are made and for results that arrive later from background jobs
 * (chat/background-jobs.ts, chat/pipeline-updates.ts).
 * See docs/specs/11-slack-channel.md.
 */
export async function deliverToSlack(message: ChatMessageRow, opts: { dmChannelId?: string } = {}): Promise<void> {
  const { data: conversation, error } = await serviceClient()
    .from('conversations')
    .select('child_id')
    .eq('id', message.conversationId)
    .maybeSingle();
  if (error || !conversation) throw new Error(`conversation ${message.conversationId} not found: ${error?.message ?? 'no row'}`);

  const children = await listFamilyChildren(message.familyId);
  const child = children.find(c => c.id === conversation.child_id);
  if (!child) return;

  const slackMessage = chatMessage({
    content: message.content,
    status: message.status,
    toolResults: message.toolResults,
    childId: child.id,
    firstName: child.firstName,
    childLabel: children.length > 1,
  });

  if (message.externalRef) {
    await updateMessage(message.externalRef.channel, message.externalRef.ts, slackMessage);
    return;
  }

  const target = opts.dmChannelId ?? (await getSlackLinksForFamily(message.familyId))[0]?.dmChannelId;
  if (!target) return;
  const posted = await postMessage(target, slackMessage);
  await updateStoredMessage(message.id, { externalRef: { channel: posted.channel, ts: posted.ts } });
}

/**
 * For the background jobs: deliver a just-updated message if it belongs to a
 * Slack DM. Never throws — a Slack outage must not fail the goals, plan or
 * report job that produced the result; the result is saved either way.
 */
export async function deliverIfSlack(message: ChatMessageRow): Promise<void> {
  if (message.channel !== 'slack' || !slackConfigured()) return;
  try {
    await deliverToSlack(message);
  } catch (err) {
    console.error(`[slack] delivering message ${message.id} failed:`, err);
  }
}

/**
 * goal-suggestions.generate is done (or gave up) for a child with no goals
 * yet: a Slack parent gets the Choose goals button in their DM
 * (docs/specs/12-slack-first.md §4). Never throws, like deliverIfSlack.
 */
export async function notifySuggestionsIfSlack(familyId: string, childId: string, opts: { failed?: boolean } = {}): Promise<void> {
  if (!slackConfigured()) return;
  try {
    const link = (await getSlackLinksForFamily(familyId))[0];
    if (!link) return;
    const child = (await listFamilyChildren(familyId)).find(c => c.id === childId);
    if (!child) return;
    if ((await getGoals(childId, { statuses: ['active'] })).length) return;
    await postMessage(link.dmChannelId, suggestionsReadyMessage(child.id, child.firstName, opts));
  } catch (err) {
    console.error(`[slack] telling family ${familyId} about goal suggestions failed:`, err);
  }
}
