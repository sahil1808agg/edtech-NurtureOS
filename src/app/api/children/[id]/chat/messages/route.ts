import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../lib/db/server';
import { getOrCreateConversation } from '../../../../../../server/db/conversations';
import { appendMessage, listMessages, CHAT_HISTORY_LIMIT } from '../../../../../../server/db/messages';
import { callChatModel } from '../../../../../../server/llm/chat-client';
import { versionTag } from '../../../../../../server/prompts/version';
import { buildOrchestratorSystemPrompt } from '../../../../../../server/prompts/chat-orchestrator';
import { AGENT_TOOL_DEFINITIONS_FOR_MODEL, AgentCallArgs, AGENT_NAMES, type AgentName } from '../../../../../../server/chat/tools';
import { dispatchAgent } from '../../../../../../server/chat/orchestrator-dispatch';
import { loadChildContext } from '../../../../../../server/chat/context';
import { toChatHistory } from '../../../../../../server/chat/history';
import type { ChatTurnMessage } from '../../../../../../server/llm/types';
import { startedBackgroundJob, placeholderMessage } from '../../../../../../server/chat/background-jobs';

export const runtime = 'nodejs';

// Agent calls, not direct-apply tool calls — allows the orchestrator to chain
// e.g. report_analysis_agent then planning_agent in one turn. See
// docs/specs/08-orchestrator-chat.md.
const MAX_AGENT_ITERATIONS = 4;

function isAgentName(name: string): name is AgentName {
  return (AGENT_NAMES as readonly string[]).includes(name);
}

/**
 * The full chat turn: build the shared child context -> orchestrator call,
 * looping on agent hand-offs (each a nested callChatModel + tool loop of its
 * own, see orchestrator-dispatch.ts) -> persist and return the reply.
 * Replaces the classify-then-chat flow (docs/specs/04-grounded-general-routing.md)
 * with true sub-agent tool-calling. See docs/specs/08-orchestrator-chat.md.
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

  const conversation = await getOrCreateConversation(childId, child.family_id);
  const priorMessages = await listMessages(conversation.id, { since, limit: CHAT_HISTORY_LIMIT });

  const userMessage = await appendMessage({
    conversationId: conversation.id,
    familyId: child.family_id,
    role: 'user',
    content,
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
  let childContext = await loadChildContext(childId);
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
    turn = await callChatModel('chat_orchestrator', system, history, AGENT_TOOL_DEFINITIONS_FOR_MODEL, child.family_id, requestId, { firstCall: true });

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
            familyId: child.family_id,
            childId,
            conversationId: conversation.id,
            messageId: userMessage.id,
            actorProfileId: user.id,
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
      childContext = await loadChildContext(childId);
      system = buildOrchestratorSystemPrompt(childContext);

      turn = await callChatModel('chat_orchestrator', system, history, AGENT_TOOL_DEFINITIONS_FOR_MODEL, child.family_id, requestId);
    }
  } catch (err) {
    console.error('[chat/messages] turn failed:', err);
    return NextResponse.json(
      { userMessage, error: err instanceof Error ? err.message : 'Chat model call failed' },
      { status: 502 },
    );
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
    ? placeholderMessage(job, child.first_name, toolResults)
    : { content: turn.message.content, status: undefined, toolResults };

  const assistantMessage = await appendMessage({
    conversationId: conversation.id,
    familyId: child.family_id,
    role: 'assistant',
    content: reply.content,
    status: reply.status,
    toolResults: reply.toolResults,
    promptVersion: versionTag('chat_orchestrator'),
    modelDeployment: turn.model,
  });

  return NextResponse.json({ userMessage, assistantMessage });
}
