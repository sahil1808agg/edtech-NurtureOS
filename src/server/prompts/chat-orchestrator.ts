import { renderPromptTemplate } from './load-template.js';
import type { MessageChannel } from '../db/messages.js';

/**
 * The orchestrator's system prompt. Identifies what the parent is actually
 * asking for, calls the matching agent(s) as tools, then writes the reply
 * the parent sees using what came back — the orchestrator writes the final
 * text, it does not just relay an agent's draft verbatim (an agent's output
 * is working material, same trust level as a tool result today). Replaces
 * chat-route.ts's classify step and chat.ts's single routed prompt.
 *
 * Wording lives in templates/chat-orchestrator.md, not here — open that file
 * to review or edit what's actually sent to the model. See
 * docs/specs/08-orchestrator-chat.md.
 */

export interface ChildContext {
  childName: string;
  /** Today's date and the child's age, grade and board, in one sentence — for the agents whose answers depend on it. */
  aboutChild: string;
  /** Where this conversation is — the reply is written for it (length, format). */
  channel: MessageChannel;
  /** Non-excluded findings from the child's most recent non-rejected finding set, with ids — headed by the report's date. */
  activeFindingsSummary: string;
  /** Current plan activities, with ids — for a child on goals, each goal's cycle, its progress, and this week day by day. */
  currentPlanSummary: string;
  /** Preferences the parent has stated in chat and asked to be saved (see update_family_interests), e.g. "wants more arts activities". */
  standingPreferences: string;
  /** The child's most recent report, if any — carried through to the chat UI so it can open the evidence side panel, independent of which agent (if any) the orchestrator delegated to. */
  report: { id: string; sourceType: 'pdf' | 'photo' } | null;
}

/** How long and how formatted a reply should be where the parent reads it. */
const CHANNEL_GUIDE: Record<MessageChannel, string> = {
  slack:
    'This conversation is a Slack DM, usually read on a phone. Keep the reply short: about 6 lines at most, answering exactly what was asked. Use at most a few short bullets and no headings. If there is more to say, end with one short offer ("Want the full list?") rather than writing it all. Slack has no Today tab: when the parent asks about today, a card with today\'s activities and their Done / Not today buttons is posted right under your reply, so point to "the card below" to mark them — never to a Today tab or the app.',
  app: 'This conversation is in the NurtureOS app. Answer what was asked, clearly and in a warm, plain voice. Use short bullets for lists; avoid long walls of text and headings unless the answer genuinely has several parts.',
};

/** HOW NURTUREOS WORKS — shared with the generic agent, which answers questions about the product. */
export function nurtureosFacts(): string {
  return renderPromptTemplate('nurtureos-facts', {});
}

export function buildOrchestratorSystemPrompt(ctx: ChildContext): string {
  return renderPromptTemplate('chat-orchestrator', {
    childName: ctx.childName,
    channelGuide: CHANNEL_GUIDE[ctx.channel],
    nurtureosFacts: nurtureosFacts(),
  });
}
