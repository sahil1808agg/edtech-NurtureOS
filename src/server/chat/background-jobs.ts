import { getConversationByChild } from '../db/conversations.js';
import { appendMessage, getPendingJobMessage, updateMessage } from '../db/messages.js';
import { deliverIfSlack } from '../channels/slack/deliver.js';

/**
 * Goals and plans are built by background jobs (goals.generate, cycles.start)
 * that take a minute or two. When chat starts one, the reply to the parent is
 * not the model's own text — that tended to describe goals that didn't exist
 * yet and to tell the parent to come back later. Instead the reply is a fixed
 * "working on it" placeholder (status pending, so it shows the moving dots),
 * and the job replaces that same message with its result when it's done: the
 * parent sees the outcome right where they asked, without leaving the chat.
 * Same pattern as a report attached in chat (chat/pipeline-updates.ts).
 */
export type BackgroundJob = 'goals' | 'plan';

/** The chat tools that start each job. */
const JOB_BY_TOOL: Record<string, BackgroundJob> = { update_goals: 'goals', build_plan: 'plan' };

export function placeholderText(job: BackgroundJob, firstName: string): string {
  return job === 'goals'
    ? `Working on ${firstName}’s goals from what you asked — you’ll see them right here in a minute or two.`
    : `Building ${firstName}’s plan for the next few weeks — it’ll appear right here shortly.`;
}

/**
 * Which background job (if any) a chat turn started — from the direct-apply
 * tool calls its agents made. A tool that was refused (ok: false) started
 * nothing, and the model's own reply explains why.
 */
export function startedBackgroundJob(toolCalls: Array<{ call: { name: string }; result: { ok: boolean } }>): BackgroundJob | null {
  for (const t of toolCalls) {
    const job = JOB_BY_TOOL[t.call.name];
    if (job && t.result.ok) return job;
  }
  return null;
}

/** The placeholder message to save: pending, and tagged so the job can find it. */
export function placeholderMessage(job: BackgroundJob, firstName: string, toolResults?: object) {
  return {
    content: placeholderText(job, firstName),
    status: 'pending' as const,
    toolResults: { ...(toolResults ?? {}), backgroundJob: job },
  };
}

/**
 * Posts a job's result to the child's chat: replaces the job's pending
 * placeholder if there is one, else adds a new message (a job started from a
 * button outside chat). Does nothing if the child has no conversation.
 */
export async function postJobResult(childId: string, job: BackgroundJob, content: string, toolResults?: unknown): Promise<void> {
  const conversation = await getConversationByChild(childId);
  if (!conversation) return;

  const pending = await getPendingJobMessage(conversation.id, job);
  if (pending) {
    // toolResults is replaced, not merged — the result's own actions (e.g.
    // "Build a plan") take over and the backgroundJob tag goes.
    const updated = await updateMessage(pending.id, { content, status: 'complete', toolResults: toolResults ?? null });
    // Asked for in a Slack DM: the placeholder there turns into the result too (docs/specs/11-slack-channel.md).
    await deliverIfSlack(updated);
    return;
  }
  await appendMessage({ conversationId: conversation.id, familyId: conversation.familyId, role: 'assistant', content, status: 'complete', toolResults });
}
