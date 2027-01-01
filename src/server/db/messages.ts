import { serviceClient } from '../../lib/db/clients.js';

export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'pending' | 'complete';
/** Where a message was said (migration 0026). The app thread and a Slack DM share a conversation but not their history. */
export type MessageChannel = 'app' | 'slack';
/** Where a message lives on its channel — for Slack, the DM and the message ts, so a placeholder can be edited in place. */
export interface ExternalRef {
  channel: string;
  ts: string;
}

export interface ChatMessageRow {
  id: string;
  conversationId: string;
  familyId: string;
  role: MessageRole;
  content: string;
  toolCalls: unknown | null;
  toolResults: unknown | null;
  attachmentReportId: string | null;
  status: MessageStatus;
  routeClassification: 'grounded' | 'general' | 'mixed' | null;
  promptVersion: string | null;
  modelDeployment: string | null;
  channel: MessageChannel;
  externalRef: ExternalRef | null;
  createdAt: string;
}

const COLUMNS =
  'id, conversation_id, family_id, role, content, tool_calls, tool_results, attachment_report_id, status, route_classification, prompt_version, model_deployment, channel, external_ref, created_at';

interface MessageRowDb {
  id: string;
  conversation_id: string;
  family_id: string;
  role: MessageRole;
  content: string;
  tool_calls: unknown | null;
  tool_results: unknown | null;
  attachment_report_id: string | null;
  status: MessageStatus;
  route_classification: 'grounded' | 'general' | 'mixed' | null;
  prompt_version: string | null;
  model_deployment: string | null;
  channel: MessageChannel;
  external_ref: ExternalRef | null;
  created_at: string;
}

function fromRow(row: MessageRowDb): ChatMessageRow {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    familyId: row.family_id,
    role: row.role,
    content: row.content,
    toolCalls: row.tool_calls,
    toolResults: row.tool_results,
    attachmentReportId: row.attachment_report_id,
    status: row.status,
    routeClassification: row.route_classification,
    promptVersion: row.prompt_version,
    modelDeployment: row.model_deployment,
    channel: row.channel,
    externalRef: row.external_ref,
    createdAt: row.created_at,
  };
}

export interface AppendMessageInput {
  conversationId: string;
  familyId: string;
  role: MessageRole;
  content: string;
  toolCalls?: unknown;
  toolResults?: unknown;
  attachmentReportId?: string;
  status?: MessageStatus;
  routeClassification?: 'grounded' | 'general' | 'mixed';
  promptVersion?: string;
  modelDeployment?: string;
  /** Defaults to 'app'. */
  channel?: MessageChannel;
}

export async function appendMessage(input: AppendMessageInput): Promise<ChatMessageRow> {
  const { data, error } = await serviceClient()
    .from('messages')
    .insert({
      conversation_id: input.conversationId,
      family_id: input.familyId,
      role: input.role,
      content: input.content,
      tool_calls: input.toolCalls ?? null,
      tool_results: input.toolResults ?? null,
      attachment_report_id: input.attachmentReportId ?? null,
      status: input.status ?? 'complete',
      route_classification: input.routeClassification ?? null,
      prompt_version: input.promptVersion ?? null,
      model_deployment: input.modelDeployment ?? null,
      channel: input.channel ?? 'app',
    })
    .select(COLUMNS)
    .single();

  if (error || !data) throw new Error(`appending message to conversation ${input.conversationId}: ${error?.message}`);
  return fromRow(data);
}

/**
 * The newest "working on it" placeholder for a background job in a
 * conversation (chat/background-jobs.ts) — still pending, tagged with
 * tool_results.backgroundJob — or null if there isn't one.
 */
export async function getPendingJobMessage(conversationId: string, job: string): Promise<ChatMessageRow | null> {
  const { data, error } = await serviceClient()
    .from('messages')
    .select(COLUMNS)
    .eq('conversation_id', conversationId)
    .eq('status', 'pending')
    .eq('tool_results->>backgroundJob', job)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`fetching pending ${job} message for conversation ${conversationId}: ${error.message}`);
  return data ? fromRow(data) : null;
}

/** The checkpoint question posted for a cycle (jobs/cycles-end.ts), found by the cycleId it carries. */
export async function getCheckpointMessage(conversationId: string, cycleId: string): Promise<ChatMessageRow | null> {
  const { data, error } = await serviceClient()
    .from('messages')
    .select(COLUMNS)
    .eq('conversation_id', conversationId)
    .eq('tool_results->>cycleId', cycleId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`fetching checkpoint message for cycle ${cycleId}: ${error.message}`);
  return data ? fromRow(data) : null;
}

/** Default page size for listMessages. */
export const MESSAGE_PAGE_SIZE = 50;

/**
 * Specific messages of one conversation, by id, oldest first — so the chat
 * thread can refresh the few it already shows from before its session (a
 * report still being read) without reading anything else from earlier.
 */
export async function getMessagesByIds(conversationId: string, ids: string[]): Promise<ChatMessageRow[]> {
  if (!ids.length) return [];
  const { data, error } = await serviceClient()
    .from('messages')
    .select(COLUMNS)
    .eq('conversation_id', conversationId)
    .in('id', ids)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`fetching messages for conversation ${conversationId}: ${error.message}`);
  return (data ?? []).map(fromRow);
}

/**
 * How many recent messages (3 exchanges) the orchestrator replays as history.
 * Enough for short-range references ("yes, do that", "why?"); everything
 * else — findings, plan, preferences — is rebuilt fresh into the system
 * prompt each turn (chat/context.ts), so older turns would only repeat it,
 * possibly stale.
 */
export const CHAT_HISTORY_LIMIT = 6;

/**
 * The latest `limit` messages (before `before` / from `since`, if given), oldest first.
 * Fetched newest-first and reversed: ordering ascending with a limit
 * returned the conversation's *first* 50, so past 50 messages the thread
 * and the chat model's history both lost everything recent.
 */
export async function listMessages(
  conversationId: string,
  opts: { before?: string; since?: string; limit?: number; channel?: MessageChannel } = {},
): Promise<ChatMessageRow[]> {
  let query = serviceClient()
    .from('messages')
    .select(COLUMNS)
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(opts.limit ?? MESSAGE_PAGE_SIZE);

  if (opts.before) query = query.lt('created_at', opts.before);
  if (opts.since) query = query.gte('created_at', opts.since);
  if (opts.channel) query = query.eq('channel', opts.channel);

  const { data, error } = await query;
  if (error) throw new Error(`listing messages for conversation ${conversationId}: ${error.message}`);
  return (data ?? []).map(fromRow).reverse();
}

export async function updateMessage(
  id: string,
  patch: Partial<Pick<ChatMessageRow, 'content' | 'status' | 'toolResults' | 'externalRef'>>,
): Promise<ChatMessageRow> {
  const update: Record<string, unknown> = {};
  if (patch.externalRef !== undefined) update.external_ref = patch.externalRef;
  if (patch.content !== undefined) update.content = patch.content;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.toolResults !== undefined) update.tool_results = patch.toolResults;

  const { data, error } = await serviceClient().from('messages').update(update).eq('id', id).select(COLUMNS).single();
  if (error || !data) throw new Error(`updating message ${id}: ${error?.message}`);
  return fromRow(data);
}

/** The most recently attached report in a conversation, regardless of status — for the report-analysis agent's "not there yet" case (docs/specs/08-orchestrator-chat.md). */
export async function getLatestAttachedReportId(conversationId: string): Promise<string | null> {
  const { data } = await serviceClient()
    .from('messages')
    .select('attachment_report_id')
    .eq('conversation_id', conversationId)
    .not('attachment_report_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return data?.attachment_report_id ?? null;
}

/** The oldest unresolved placeholder for a given report attachment — see docs/specs/05-pipeline-live-updates.md. */
export async function getPendingMessageForReport(reportId: string): Promise<ChatMessageRow | null> {
  const { data } = await serviceClient()
    .from('messages')
    .select(COLUMNS)
    .eq('attachment_report_id', reportId)
    .eq('status', 'pending')
    .maybeSingle();

  return data ? fromRow(data) : null;
}
