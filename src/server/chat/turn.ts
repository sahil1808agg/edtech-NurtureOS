import { getOrCreateConversation } from '../db/conversations.js';
import { appendMessage, listMessages, CHAT_HISTORY_LIMIT, type ChatMessageRow, type MessageChannel } from '../db/messages.js';
import { callChatModel } from '../llm/chat-client.js';
import { versionTag } from '../prompts/version.js';
import { buildOrchestratorSystemPrompt } from '../prompts/chat-orchestrator.js';
import { AGENT_TOOL_DEFINITIONS_FOR_MODEL, AgentCallArgs, AGENT_NAMES, type AgentName } from './tools.js';
import { dispatchAgent } from './orchestrator-dispatch.js';
import { loadChildContext } from './context.js';
import { toChatHistory } from './history.js';
import type { ChatTurnMessage } from '../llm/types.js';
import { startedBackgroundJob, placeholderMessage } from './background-jobs.js';

// Agent calls, not direct-apply tool calls — allows the orchestrator to chain
// e.g. report_analysis_agent then planning_agent in one turn. See
// docs/specs/08-orchestrator-chat.md.
const MAX_AGENT_ITERATIONS = 4;

function isAgentName(name: string): name is AgentName {
  return (AGENT_NAMES as readonly string[]).includes(name);
}

export interface ChatTurnInput {
  childId: string;
  familyId: string;
  childFirstName: string;
  /** The parent's profile id — recorded on anything their tools change. */
  profileId: string;
  content: string;
  /** Only messages from here on (on the same channel) are replayed to the model. */
  since: string;
  channel: MessageChannel;
}

export type ChatTurnResult =
  | { ok: true; userMessage: ChatMessageRow; assistantMessage: ChatMessageRow }
  | { ok: false; userMessage: ChatMessageRow; error: string };

/**
 * The full chat turn: build the shared child context -> orchestrator call,
 * looping on agent hand-offs (each a nested callChatModel + tool loop of its
 * own, see orchestrator-dispatch.ts) -> persist and return the reply.
 * Callers check the parent owns the child first — the app's chat route by
 * session, Slack by its channel link (docs/specs/11-slack-channel.md).
 * See docs/specs/08-orchestrator-chat.md.
 */
export async function runChatTurn(input: ChatTurnInput): Promise<ChatTurnResult> {
  const { childId, familyId, content, channel } = input;

  const conversation = await getOrCreateConversation(childId, familyId);
  const priorMessages = await listMessages(conversation.id, { since: input.since, limit: CHAT_HISTORY_LIMIT, channel });

  const userMessage = await appendMessage({
    conversationId: conversation.id,
    familyId,
    role: 'user',
    content,
    channel,
  });

  // Reloaded after every agent hand-off below (not just once per turn) — an
  // agent call can mutate the plan/findings/profile (e.g. regenerate_plan),
  // and both the orchestrator's own next call and any agent called in a
  // later iteration need CHILD CONTEXT to reflect that, not the pre-call
  // snapshot. Without this, the orchestrator's final reply (and a
  // same-turn second agent call) describe the plan as it was BEFORE
  // regenerate_plan ran, not what it actually produced — observed in
  // practice: a regenerated plan that added local activities, described
  // back to the parent as the old all-home plan.
  let childContext = await loadChildContext(childId, { channel });
  let system = buildOrchestratorSystemPrompt(childContext);
  const history: ChatTurnMessage[] = [...toChatHistory(priorMessages), { role: 'user', content }];

  // One id for this whole turn — the orchestrator call, every agent it hands
  // off to, and any tool-triggered model call (e.g. regenerate_plan) all log
  // under it, so the observability dashboard can show them as one workflow.
  // See migration 0014.
  const requestId = crypto.randomUUID();

  const collectedToolResults: unknown[] = [];
  // Every direct-apply tool the agents called this turn — to spot a goals/plan job starting.
  const agentToolCalls: Awaited<ReturnType<typeof dispatchAgent>>['toolCalls'] = [];
  let turn;
  let iterations = 0;

  try {
    turn = await callChatModel('chat_orchestrator', system, history, AGENT_TOOL_DEFINITIONS_FOR_MODEL, familyId, requestId, { firstCall: true });

    while (turn.message.toolCalls?.length && iterations < MAX_AGENT_ITERATIONS) {
      iterations += 1;
      const calls = turn.message.toolCalls;

      const results = await Promise.all(
        calls.map(async call => {
          if (!isAgentName(call.name)) {
            return { text: `Error: unknown agent "${call.name}"`, toolCalls: [] };
          }
          const parsed = AgentCallArgs.safeParse(call.args);
          if (!parsed.success) {
            return { text: `Error: ${parsed.error.message}`, toolCalls: [] };
          }
          return dispatchAgent(call.name, parsed.data.question, {
            familyId,
            childId,
            conversationId: conversation.id,
            messageId: userMessage.id,
            actorProfileId: input.profileId,
            childContext,
            latestUserMessage: content,
            requestId,
          });
        }),
      );

      agentToolCalls.push(...results.flatMap((r) => r.toolCalls));
      collectedToolResults.push(
        ...calls.map((call, i) => ({ agent: call.name, question: (call.args as { question?: string })?.question, result: results[i].text, toolCalls: results[i].toolCalls })),
      );

      history.push(turn.message);
      for (const [i, call] of calls.entries()) {
        history.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: results[i].text });
      }

      // An agent just ran and may have mutated the plan/findings/profile —
      // refresh CHILD CONTEXT before the orchestrator composes its reply (or
      // hands off again) so it isn't grounded in the pre-call snapshot.
      childContext = await loadChildContext(childId, { channel });
      system = buildOrchestratorSystemPrompt(childContext);

      turn = await callChatModel('chat_orchestrator', system, history, AGENT_TOOL_DEFINITIONS_FOR_MODEL, familyId, requestId);
    }
  } catch (err) {
    console.error('[chat/turn] turn failed:', err);
    return { ok: false, userMessage, error: err instanceof Error ? err.message : 'Chat model call failed' };
  }

  // The evidence report comes from childContext (the child's latest report),
  // not from which agent handled this turn — the orchestrator doesn't always
  // delegate to report_analysis_agent even for report questions (it may
  // answer directly from the findings already in its own context), so gating
  // the evidence panel on that delegation would miss those replies.
  const toolResults =
    collectedToolResults.length || childContext.report
      ? { agentCalls: collectedToolResults, report: childContext.report }
      : undefined;

  // A turn that started building goals or a plan replies with a fixed
  // "working on it" message that the job then replaces with its result
  // (chat/background-jobs.ts) — not the model's text, which described goals
  // before they existed and sent the parent off to check back later.
  const job = startedBackgroundJob(agentToolCalls);
  const reply = job
    ? placeholderMessage(job, input.childFirstName, toolResults)
    : { content: turn.message.content, status: undefined, toolResults };

  const assistantMessage = await appendMessage({
    conversationId: conversation.id,
    familyId,
    role: 'assistant',
    content: reply.content,
    status: reply.status,
    toolResults: reply.toolResults,
    promptVersion: versionTag('chat_orchestrator'),
    modelDeployment: turn.model,
    channel,
  });

  return { ok: true, userMessage, assistantMessage };
}
