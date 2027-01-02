import type { ResourceLink, NearbyLink } from '../../goals/activity-links.js';
import type { SlackBlock, SlackMessage } from './client.js';
import { ACTION_LABEL, SECONDARY_ACTIONS, findActions, findProposalId, findCycleId, type MessageAction } from '../../../lib/chat-actions.js';
import { isChatNextStep, nextStepPrompt, type ChatNextStep } from '../../../lib/chat-next-step.js';

/**
 * How NurtureOS looks in a Slack DM: chat replies (markdown → Slack mrkdwn,
 * with the same next-step buttons as the app thread), the Today card, and the
 * button payloads the interactions route reads back. Pure — no I/O.
 * See docs/specs/11-slack-channel.md.
 */

/** Slack caps a section block's text at 3,000 characters. */
const SECTION_LIMIT = 3000;
/** …and a message at 50 blocks; leave room for buttons and a context line. */
const MAX_SECTIONS = 45;

// ---------- markdown → mrkdwn ----------

function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The model writes GitHub-flavoured markdown; Slack's mrkdwn differs:
 * *bold* not **bold**, _italic_, <url|text> links, no headings. Code spans
 * and blocks are left as they are (same syntax in both).
 */
export function markdownToMrkdwn(markdown: string): string {
  const BOLD = '\u0001';
  const parts = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // code: untouched
      let s = escapeMrkdwn(part);
      s = s.replace(/^#{1,6}\s+(.+?)\s*#*$/gm, `${BOLD}$1${BOLD}`);
      s = s.replace(/^(\s*)[-*+]\s+/gm, '$1• ');
      s = s.replace(/\*\*(.+?)\*\*/g, `${BOLD}$1${BOLD}`);
      s = s.replace(/__(.+?)__/g, `${BOLD}$1${BOLD}`);
      s = s.replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\w)/g, '$1_$2_');
      s = s.replace(/~~(.+?)~~/g, '~$1~');
      s = s.replace(/!?\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>');
      return s.replace(new RegExp(BOLD, 'g'), '*');
    })
    .join('');
}

/** Splits text into chunks Slack will take as section blocks — at paragraph, then line, then hard breaks. */
export function splitForSections(text: string, limit = SECTION_LIMIT): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = window.lastIndexOf('\n\n');
    if (cut < limit / 2) cut = window.lastIndexOf('\n');
    if (cut < limit / 2) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function sections(mrkdwn: string): SlackBlock[] {
  return splitForSections(mrkdwn)
    .slice(0, MAX_SECTIONS)
    .map(text => ({ type: 'section', text: { type: 'mrkdwn', text } }));
}

/** Slack notification text: plain, short. */
function fallbackText(markdown: string): string {
  const plain = markdown.replace(/[*_#`>~]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
  return plain.length > 300 ? `${plain.slice(0, 297)}…` : plain;
}

// ---------- buttons ----------

/**
 * What a button does, carried in its value and read back by the
 * interactions route. `c` is always the child — re-checked against the
 * clicking parent's family there, never trusted.
 */
export type ButtonPayload =
  | { kind: 'action'; c: string; action: MessageAction; p?: string }
  | { kind: 'text'; c: string; t: string }
  | { kind: 'activity'; c: string; src: 'plan' | 'goal'; a: string; status: 'done' | 'skipped' }
  | { kind: 'pick_child'; c: string };

export function encodeButton(payload: ButtonPayload): string {
  return JSON.stringify(payload);
}

export function decodeButton(value: string | undefined): ButtonPayload | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as ButtonPayload;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.c !== 'string') return null;
    if (!['action', 'text', 'activity', 'pick_child'].includes(parsed.kind)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function button(text: string, payload: ButtonPayload, actionId: string, primary = false): SlackBlock {
  return {
    type: 'button',
    text: { type: 'plain_text', text: text.slice(0, 75), emoji: true },
    value: encodeButton(payload),
    action_id: actionId,
    ...(primary ? { style: 'primary' } : {}),
  };
}

/**
 * The next-step buttons for a message, the same ones the app thread shows:
 * toolResults.actions (e.g. "Build a plan", "Apply these changes") or, failing
 * that, toolResults.nextStep's examples (lib/chat-next-step.ts).
 */
export function messageButtons(toolResults: unknown, childId: string, firstName: string): SlackBlock | null {
  const actions = findActions(toolResults);
  // p: the id the buttons act on — a goals preview's proposal, or a checkpoint question's cycle.
  const proposalId = findProposalId(toolResults) ?? findCycleId(toolResults) ?? undefined;
  const elements: SlackBlock[] = actions.map((action, i) =>
    button(ACTION_LABEL[action], { kind: 'action', c: childId, action, p: proposalId }, `chat_action_${i}`, i === 0 && !SECONDARY_ACTIONS.has(action)),
  );

  if (elements.length === 0) {
    const nextStep = (toolResults as { nextStep?: unknown } | null)?.nextStep;
    if (isChatNextStep(nextStep)) elements.push(...nextStepButtons(nextStep, childId, firstName));
  }

  return elements.length ? { type: 'actions', elements: elements.slice(0, 5) } : null;
}

export function nextStepButtons(step: ChatNextStep, childId: string, firstName: string): SlackBlock[] {
  return nextStepPrompt(step, firstName).examples.map((example, i) =>
    example.action
      ? button(example.label, { kind: 'action', c: childId, action: example.action }, `next_step_${i}`, i === 0)
      : button(example.label, { kind: 'text', c: childId, t: example.text ?? example.label }, `next_step_${i}`),
  );
}

// ---------- messages ----------

/** A chat reply (or a job's result) as a Slack message. Pending ones get an hourglass so they read as in progress. */
export function chatMessage(input: {
  content: string;
  status: 'pending' | 'complete';
  toolResults: unknown;
  childId: string;
  firstName: string;
  /** Shown as a small context line when the parent has more than one child. */
  childLabel?: boolean;
}): SlackMessage {
  const body = input.status === 'pending' ? `⏳ ${input.content}` : input.content;
  const blocks: SlackBlock[] = [];
  if (input.childLabel) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `About *${escapeMrkdwn(input.firstName)}*` }] });
  blocks.push(...sections(markdownToMrkdwn(body)));
  if (input.status === 'complete') {
    const buttons = messageButtons(input.toolResults, input.childId, input.firstName);
    if (buttons) blocks.push(buttons);
  }
  return { text: fallbackText(body), blocks };
}

export function plainMessage(markdown: string, extra: SlackBlock[] = []): SlackMessage {
  return { text: fallbackText(markdown), blocks: [...sections(markdownToMrkdwn(markdown)), ...extra] };
}

export function linkButtonMessage(markdown: string, label: string, url: string): SlackMessage {
  return plainMessage(markdown, [
    { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: label }, url, action_id: 'open_link', style: 'primary' }] },
  ]);
}

/** Opens the Add a child form (docs/specs/12-slack-first.md §3). Not a ButtonPayload: there is no child yet. */
export const ADD_CHILD_ACTION_ID = 'open_add_child';

function addChildButton(): SlackBlock {
  return {
    type: 'actions',
    elements: [{ type: 'button', text: { type: 'plain_text', text: 'Add your child' }, action_id: ADD_CHILD_ACTION_ID, style: 'primary' }],
  };
}

/**
 * The first thing a parent sees, and what the bot repeats until they've added
 * a child (docs/specs/12-slack-first.md §2). `name` only on the very first one.
 */
export function welcomeMessage(name?: string | null): SlackMessage {
  const firstName = name?.trim().split(/\s+/)[0];
  const hello = firstName ? `Hi ${firstName} 👋` : 'Hi 👋';
  return plainMessage(
    `${hello} I’m NurtureOS. I help you set goals for your child and plan small things to do together each day — right here in Slack.\n\nFirst, tell me about your child.`,
    [addChildButton()],
  );
}

/** Opens the Choose goals form for the child in the button's value (docs/specs/12-slack-first.md §4). */
export const CHOOSE_GOALS_ACTION_ID = 'open_choose_goals';

function chooseGoalsButton(childId: string): SlackBlock {
  return {
    type: 'actions',
    elements: [{ type: 'button', text: { type: 'plain_text', text: 'Choose goals' }, action_id: CHOOSE_GOALS_ACTION_ID, value: childId, style: 'primary' }],
  };
}

/** A child with no goals yet (docs/specs/12-slack-first.md §2). */
export function setGoalsMessage(childId: string, firstName: string): SlackMessage {
  return plainMessage(`Let’s set some goals for *${firstName}*.`, [chooseGoalsButton(childId)]);
}

/** goal-suggestions.generate finished for a Slack parent — or gave up, and they can still write their own. */
export function suggestionsReadyMessage(childId: string, firstName: string, opts: { failed?: boolean } = {}): SlackMessage {
  const text = opts.failed
    ? `I couldn’t suggest goals for *${firstName}* just now, but you can write your own.`
    : `Here are some goals for *${firstName}*. Pick the ones that matter to you, or add your own.`;
  return plainMessage(text, [chooseGoalsButton(childId)]);
}

/** "add child" typed in the DM — only a button can open the form. */
export function addChildMessage(): SlackMessage {
  return plainMessage('Tap below to add a child.', [addChildButton()]);
}

export function childPickerMessage(prompt: string, children: Array<{ id: string; firstName: string }>): SlackMessage {
  return plainMessage(prompt, [
    {
      type: 'actions',
      elements: children.slice(0, 5).map((child, i) => button(child.firstName, { kind: 'pick_child', c: child.id }, `pick_child_${i}`)),
    },
  ]);
}

// ---------- Today card ----------

export interface TodayCardActivity {
  id: string;
  title: string;
  instructions: string;
  estimatedMinutes: number | null;
  source?: 'goal';
  dayStatus: 'todo' | 'done' | 'skipped';
  /** A session skipped today: the day it was moved to, or null when no day that week had room. */
  movedTo?: string | null;
  /** The curated resource it uses, if any. */
  resource?: ResourceLink | null;
  /** For an outing: nearby places to do it. */
  nearby?: NearbyLink[];
  /** How to do it, in order — for a home activity these can hold the puzzles or questions themselves. */
  steps?: string[];
}

/** A section's text tops out at 3000 characters in Slack. */
const SECTION_MAX = 3000;

/** The steps as a numbered list, without the nearby places (they get their own line). */
function stepsText(activity: TodayCardActivity): string {
  const steps = (activity.steps ?? []).filter(s => !s.startsWith('Try one of these nearby:'));
  return steps.map((s, i) => `${i + 1}. ${escapeMrkdwn(s.replace(/\s+/g, ' ').trim())}`).join('\n');
}

/** Where to do it: the resource's link, or up to three nearby places with their distance. */
function linksLine(activity: TodayCardActivity): string | null {
  if (activity.resource) return `📖 <${activity.resource.url}|${escapeMrkdwn(activity.resource.title)}>`;
  const nearest = [...(activity.nearby ?? [])].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
  const places = nearest.slice(0, 3).map(p => {
    const name = p.url ? `<${p.url}|${escapeMrkdwn(p.name)}>` : escapeMrkdwn(p.name);
    return p.distanceKm != null ? `${name} (${p.distanceKm} km)` : name;
  });
  return places.length ? `📍 Nearby: ${places.join(' · ')}` : null;
}

const STATUS_LINE: Record<'done' | 'skipped', string> = { done: '✅ Done', skipped: '⏭ Skipped today' };

/** "⏭ Skipped today — moved to Mon 4 Jan", or just "⏭ Skipped today". */
function statusLine(activity: TodayCardActivity): string {
  if (activity.dayStatus !== 'skipped' || !activity.movedTo) return STATUS_LINE[activity.dayStatus as 'done' | 'skipped'];
  const day = new Date(`${activity.movedTo}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${STATUS_LINE.skipped} — moved to ${day}`;
}

/** Cuts text to `max` characters, keeping its line breaks. */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function shorten(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/**
 * Today's activities for one child, each with Done / Not today — or, once
 * marked, its status in place of the buttons. Rebuilt after every click so
 * the card always shows the day as it stands.
 */
export function todayCard(input: { childId: string; firstName: string; activities: TodayCardActivity[]; appUrl?: string }): SlackMessage {
  const { childId, firstName, activities } = input;
  const remaining = activities.filter(a => a.dayStatus === 'todo').length;
  const blocks: SlackBlock[] = [{ type: 'header', text: { type: 'plain_text', text: `Today for ${firstName}`.slice(0, 150), emoji: true } }];

  if (activities.length === 0) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: 'Nothing scheduled today — a rest day.' } });
  }

  for (const activity of activities.slice(0, 15)) {
    const minutes = activity.estimatedMinutes ? ` · ${activity.estimatedMinutes} min` : '';
    const steps = stepsText(activity);
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: clip(`*${escapeMrkdwn(activity.title)}*${minutes}\n${escapeMrkdwn(shorten(activity.instructions, 280))}${steps ? `\n${steps}` : ''}`, SECTION_MAX) },
    });
    const links = linksLine(activity);
    if (links) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: links }] });
    const src = 'goal' as const;
    if (activity.dayStatus === 'todo') {
      blocks.push({
        type: 'actions',
        elements: [
          button('Done', { kind: 'activity', c: childId, src, a: activity.id, status: 'done' }, `activity_done_${activity.id}`, true),
          button('Not today', { kind: 'activity', c: childId, src, a: activity.id, status: 'skipped' }, `activity_skip_${activity.id}`),
        ],
      });
    } else {
      blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: statusLine(activity) }] });
    }
  }

  if (input.appUrl) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `<${input.appUrl}/children/${childId}|Open in NurtureOS>` }] });
  }

  const text =
    activities.length === 0
      ? `Nothing scheduled for ${firstName} today.`
      : remaining === 0
        ? `All done for ${firstName} today!`
        : `${remaining} ${remaining === 1 ? 'activity' : 'activities'} for ${firstName} today.`;
  return { text, blocks };
}
