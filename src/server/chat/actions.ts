import { serviceClient } from '../../lib/db/clients.js';
import { assertConsent } from '../consent/assert.js';
import { ConsentError } from '../consent/policy.js';
import { enqueue } from '../queue/enqueue.js';
import { getOrCreateConversation } from '../db/conversations.js';
import { appendMessage, type AppendMessageInput, type ChatMessageRow, type MessageChannel } from '../db/messages.js';
import { getProposal, goalsSnapshot, decideProposal } from '../db/goal-proposals.js';
import { getGoals, getActiveCycles } from '../db/goals.js';
import { requestGoalsGeneration } from '../pipeline/request-goals-generation.js';
import { requestCyclesStart } from '../pipeline/request-cycles-start.js';
import { placeholderMessage } from './background-jobs.js';
import type { ChosenGoal } from '../queue/jobs/goals-generate.js';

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

/** "Set long-term goals" / "Update goals from this report" — starts goals.generate; the job replaces the placeholder. */
export async function setGoalsFromChat(child: ChatActionChild): Promise<ChatActionResult> {
  const result = await requestGoalsGeneration(child.childId, {
    allowUpdate: true,
    parentRequest: 'Update the goals to reflect the latest report.',
  });
  if (!result.ok) return result;

  const updating = result.mode === 'update';
  const messages = await record(child, updating ? 'Update goals from this report' : 'Set long-term goals', placeholderMessage('goals', child.firstName));
  return { ok: true, ...messages, mode: result.mode };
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
 * "Apply these changes" under a goals preview (migration 0025). Saves the
 * stored proposal through goals.generate with applyProposalId — no model
 * call. Refused if the proposal is no longer pending or the goals have
 * changed since it was made.
 */
export async function applyGoalProposal(child: ChatActionChild, proposalId: string): Promise<ChatActionResult> {
  const proposal = await getProposal(proposalId);
  if (!proposal || proposal.childId !== child.childId) return { ok: false, status: 404, error: 'That preview was not found.' };
  if (proposal.status !== 'pending') {
    return { ok: false, status: 409, error: 'That preview has already been used or replaced by a newer one.' };
  }

  try {
    await assertConsent(serviceClient(), child.childId, 'plan_generation');
  } catch (err) {
    if (err instanceof ConsentError) return { ok: false, status: 403, error: 'No live consent to change goals for this child.', reason: err.reason };
    throw err;
  }

  // The proposal was worked out from the goals as they were then; if they've
  // changed since (another preview applied, a goal edited), saving it would
  // undo those changes.
  const [goals, running] = await Promise.all([getGoals(child.childId, { statuses: ['active'] }), getActiveCycles(child.childId)]);
  if (goalsSnapshot(goals, running) !== proposal.snapshot) {
    await decideProposal(proposalId, 'superseded');
    return { ok: false, status: 409, error: 'Your goals have changed since this preview — ask again and I’ll work it out from the goals as they are now.' };
  }

  const jobId = await enqueue(
    'goals.generate',
    { childId: child.childId, requestId: crypto.randomUUID(), applyProposalId: proposalId },
    { singletonKey: `goals:${child.childId}` },
  );
  if (!jobId) return { ok: false, status: 409, error: 'Goals for this child are already being updated.' };

  const messages = await record(child, 'Apply these changes', placeholderMessage('goals', child.firstName));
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
