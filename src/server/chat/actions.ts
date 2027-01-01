import { getOrCreateConversation } from '../db/conversations.js';
import { appendMessage, type AppendMessageInput, type ChatMessageRow, type MessageChannel } from '../db/messages.js';
import { getProposal, decideProposal } from '../db/goal-proposals.js';
import { requestGoalsGeneration } from '../pipeline/request-goals-generation.js';
import { requestCyclesStart } from '../pipeline/request-cycles-start.js';
import { placeholderMessage } from './background-jobs.js';
import { PREVIEW_EXPIRED_MESSAGE, type ChosenGoal } from '../queue/jobs/goals-generate.js';

/**
 * The buttons under a chat message (ChatThread's MessageAction) — each runs
 * without a model call and records the tap plus the reply in the thread. Shared
 * by the app's routes (session-checked) and Slack's buttons (link-checked,
 * docs/specs/11-slack-channel.md); callers check the parent owns the child.
 */
export interface ChatActionChild {
  childId: string;
  familyId: string;
  firstName: string;
  channel: MessageChannel;
}

export type ChatActionResult =
  | { ok: true; userMessage: ChatMessageRow; assistantMessage: ChatMessageRow; mode?: 'create' | 'update' }
  | { ok: false; status: number; error: string; reason?: string };

async function record(child: ChatActionChild, said: string, reply: Omit<AppendMessageInput, 'conversationId' | 'familyId' | 'role' | 'channel'>) {
  const conversation = await getOrCreateConversation(child.childId, child.familyId);
  const userMessage = await appendMessage({ conversationId: conversation.id, familyId: child.familyId, role: 'user', content: said, channel: child.channel });
  const assistantMessage = await appendMessage({ ...reply, conversationId: conversation.id, familyId: child.familyId, role: 'assistant', channel: child.channel });
  return { userMessage, assistantMessage };
}

/**
 * Slack's Choose goals form (docs/specs/12-slack-first.md §4): exactly the
 * goals the parent picked, first time only — like goal setup's "Set these
 * goals", but recorded in the thread so the job's result lands in the DM.
 */
export async function setChosenGoalsFromChat(child: ChatActionChild, chosen: ChosenGoal[]): Promise<ChatActionResult> {
  const result = await requestGoalsGeneration(child.childId, { chosenGoals: chosen });
  if (!result.ok) return result;

  const said = `Set these goals: ${chosen.map(g => g.title).join('; ')}`;
  const messages = await record(child, said, placeholderMessage('goals', child.firstName));
  return { ok: true, ...messages, mode: result.mode };
}

/** "Build a plan" / "Build a plan without a report" — starts cycles.start; the job replaces the placeholder. */
export async function buildPlanFromChat(child: ChatActionChild): Promise<ChatActionResult> {
  const result = await requestCyclesStart(child.childId);
  if (!result.ok) return result;
  const messages = await record(child, 'Build a plan', placeholderMessage('plan', child.firstName));
  return { ok: true, ...messages };
}

/**
 * "Apply these changes" under a goals preview from before spec 13
 * (docs/specs/13-chosen-goals-only.md). Previews are no longer saved, so it's
 * closed and the parent is asked again — nothing changes.
 */
export async function applyGoalProposal(child: ChatActionChild, proposalId: string): Promise<ChatActionResult> {
  const proposal = await getProposal(proposalId);
  if (!proposal || proposal.childId !== child.childId) return { ok: false, status: 404, error: 'That preview was not found.' };
  await decideProposal(proposalId, 'superseded');

  const messages = await record(child, 'Apply these changes', { content: PREVIEW_EXPIRED_MESSAGE, status: 'complete' });
  return { ok: true, ...messages };
}

/** "Keep my current goals" under a goals preview — discards the proposal; nothing about the goals changes. */
export async function keepGoals(child: ChatActionChild, proposalId: string): Promise<ChatActionResult> {
  const proposal = await getProposal(proposalId);
  if (!proposal || proposal.childId !== child.childId) return { ok: false, status: 404, error: 'That preview was not found.' };
  await decideProposal(proposalId, 'discarded');

  const messages = await record(child, 'Keep my current goals', {
    content: `Okay — ${child.firstName}’s goals stay exactly as they are. Tell me any time if you’d like to change them.`,
    status: 'complete',
  });
  return { ok: true, ...messages };
}
