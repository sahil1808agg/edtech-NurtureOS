import { ingestReport } from '../reports/ingest.js';
import { getOrCreateConversation } from '../db/conversations.js';
import { appendMessage, type ChatMessageRow, type MessageChannel } from '../db/messages.js';

/**
 * A report attached in chat: ingestReport (validation, consent, storage,
 * report.extract) plus the two thread messages — the file the parent sent and
 * the "Looking at this now…" placeholder the pipeline later fills in
 * (chat/pipeline-updates.ts). Throws ingestReport's IngestValidationError and
 * ConsentError for the caller to word. Shared by the app's attachments route
 * and Slack (docs/specs/11-slack-channel.md). See docs/specs/02-report-attachment.md.
 */
export async function attachReportToChat(input: {
  childId: string;
  familyId: string;
  file: File;
  channel: MessageChannel;
}): Promise<{ reportId: string; userMessage: ChatMessageRow; pendingMessage: ChatMessageRow }> {
  const { childId, familyId, file, channel } = input;
  const { reportId } = await ingestReport({ childId, familyId, file });

  const conversation = await getOrCreateConversation(childId, familyId);

  // Represents what the parent actually uploaded in the thread — without
  // this, only the assistant's "Looking at this now…" placeholder ever
  // showed up, with no trace of the file itself. file.name is the only
  // filename we have (reports stores a storage_path, not an original
  // name), so it's carried on this message rather than looked up later.
  const userMessage = await appendMessage({
    conversationId: conversation.id,
    familyId,
    role: 'user',
    content: file.name,
    attachmentReportId: reportId,
    channel,
  });

  const pendingMessage = await appendMessage({
    conversationId: conversation.id,
    familyId,
    role: 'assistant',
    content: 'Looking at this report now…',
    status: 'pending',
    attachmentReportId: reportId,
    channel,
  });

  return { reportId, userMessage, pendingMessage };
}
