import { ConsentError } from '../../consent/policy.js';
import { IngestValidationError } from '../../reports/ingest.js';
import { updateMessage as updateStoredMessage } from '../../db/messages.js';
import { getLinkBySlackUser, listFamilyChildren, setActiveChild, type ChannelLink, type FamilyChild } from '../../db/channel-links.js';
import { setGoalActivityDayStatus } from '../../db/goal-schedule.js';
import { runChatTurn } from '../../chat/turn.js';
import { attachReportToChat } from '../../chat/attachments.js';
import { buildPlanFromChat, applyGoalProposal, keepGoals, answerCheckpoint, type ChatActionChild, type ChatActionResult } from '../../chat/actions.js';
import { ACTION_LABEL, type MessageAction } from '../../../lib/chat-actions.js';
import { postMessage, updateMessage, respond, fileInfo, downloadFile, type SlackBlock } from './client.js';
import { plainMessage, linkButtonMessage, childPickerMessage, welcomeMessage, addChildMessage, setGoalsMessage, type ButtonPayload } from './format.js';
import { getGoals } from '../../db/goals.js';
import { ensureSlackAccount, type SlackAccount, type SlackIdentity } from './account.js';
import { buildTodayCard, sendTodayCard } from './today.js';
import { deliverToSlack } from './deliver.js';

/**
 * What happens when a parent writes to the NurtureOS bot or taps one of its
 * buttons. Runs after the events/interactions routes have acknowledged Slack
 * (within its 3s limit), so it can take as long as a chat turn takes.
 * See docs/specs/11-slack-channel.md §4.
 */

/** Slack has no "new session": a DM turn replays the last 12 hours of the DM (up to CHAT_HISTORY_LIMIT messages). */
const HISTORY_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Same limits as the app's report upload (reports/ingest.ts), checked before downloading. */
export const REPORT_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
export const REPORT_MAX_BYTES = 20 * 1024 * 1024;

const HELP = [
  'I’m NurtureOS — ask me anything about your child’s goals, plan or school report, here just like in the app.',
  '• *today* — today’s activities',
  '• *switch* — talk about a different child',
  '• *add child* — add another child',
  '• Drop a PDF or photo of a school report here to have it read',
].join('\n');

function appUrl(): string {
  const url = process.env.APP_URL;
  if (!url) throw new Error('APP_URL is not set');
  return url.replace(/\/$/, '');
}

export interface InboundMessage {
  teamId: string;
  userId: string;
  dmChannelId: string;
  text: string;
  fileIds: string[];
}

const REFUSAL: Record<Exclude<Extract<SlackAccount, { kind: 'refused' }>['reason'], 'bot'>, string> = {
  ops: 'This Slack account’s email belongs to a NurtureOS staff account, so I can’t connect it automatically. Ask an admin to link it.',
  other_slack: 'There’s already a NurtureOS account with your email, and it’s connected to a different Slack account. Disconnect that one in NurtureOS Settings, then message me again.',
};

/**
 * The parent's account, found or made from their Slack identity
 * (docs/specs/12-slack-first.md §1), greeting them if it's new to Slack.
 * Null when it can't be used — after telling them why, if `explain`.
 */
async function accountFor(identity: SlackIdentity, opts: { explain: boolean }): Promise<{ link: ChannelLink; greeted: boolean } | null> {
  const account = await ensureSlackAccount(identity);
  switch (account.kind) {
    case 'refused':
      if (opts.explain && account.reason !== 'bot') await postMessage(identity.dmChannelId, plainMessage(REFUSAL[account.reason]));
      return null;
    case 'created':
      await postMessage(account.link.dmChannelId, welcomeMessage(account.name));
      return { link: account.link, greeted: true };
    case 'linked':
      await sendWelcome(account.link, { existingAccount: true });
      return { link: account.link, greeted: true };
    case 'existing':
      return { link: account.link, greeted: false };
  }
}

/** The parent opened the bot in Slack: their account is made then, so the welcome is waiting for them. */
export async function handleAppHomeOpened(identity: SlackIdentity): Promise<void> {
  await accountFor(identity, { explain: false });
}

/**
 * The child this DM is about: the link's active child, or the only child,
 * or null when the parent has to pick (the caller shows the picker).
 */
async function resolveActiveChild(link: ChannelLink, children: FamilyChild[]): Promise<FamilyChild | null> {
  const active = children.find(c => c.id === link.activeChildId);
  if (active) return active;
  if (children.length === 1) {
    await setActiveChild(link.id, children[0].id);
    return children[0];
  }
  return null;
}

function childFor(link: ChannelLink, child: FamilyChild): ChatActionChild {
  return { childId: child.id, familyId: link.familyId, firstName: child.firstName, channel: 'slack' };
}

/** A DM from a parent. `childId` comes from a tapped example button, which names its child. */
export async function handleInboundMessage(message: InboundMessage, opts: { childId?: string } = {}): Promise<void> {
  const account = await accountFor(message, { explain: true });
  if (!account) return;
  const { link } = account;

  const children = await listFamilyChildren(link.familyId);
  if (children.length === 0) {
    // The welcome just went out for a new account; otherwise repeat it — nothing to chat about yet.
    if (!account.greeted) await postMessage(link.dmChannelId, welcomeMessage());
    return;
  }

  const text = message.text.trim();
  const command = text.toLowerCase().replace(/[.!?]+$/, '');

  if (command === 'help') {
    await postMessage(link.dmChannelId, plainMessage(HELP));
    return;
  }

  if (command === 'add child' || command === 'add a child' || command === 'add another child') {
    // A typed message has no trigger_id, so it can't open the form itself — the button can.
    await postMessage(link.dmChannelId, addChildMessage());
    return;
  }

  if (command === 'switch' || command === 'switch child' || command === 'change child') {
    if (children.length === 1) {
      await postMessage(link.dmChannelId, plainMessage(`You have one child on NurtureOS, ${children[0].firstName} — we’re already talking about them.`));
      return;
    }
    await postMessage(link.dmChannelId, childPickerMessage('Which child would you like to talk about?', children));
    return;
  }

  // A message that is just a child's name switches to them.
  const named = children.find(c => c.firstName.toLowerCase() === command);
  if (named && children.length > 1 && !message.fileIds.length) {
    await setActiveChild(link.id, named.id);
    await postMessage(link.dmChannelId, plainMessage(`Now talking about *${named.firstName}*. Type *switch* any time to change.`));
    return;
  }

  let child: FamilyChild | null = null;
  if (opts.childId) {
    child = children.find(c => c.id === opts.childId) ?? null;
    if (child && child.id !== link.activeChildId) await setActiveChild(link.id, child.id);
  }
  child ??= await resolveActiveChild(link, children);
  if (!child) {
    await postMessage(link.dmChannelId, childPickerMessage('Which child is this about? Pick one, then send your message again.', children));
    return;
  }

  if (command === 'today') {
    await sendTodayCard(link.dmChannelId, child.id, child.firstName);
    return;
  }

  if (message.fileIds.length) {
    await handleReportFile(link, child, message.fileIds[0]);
    return;
  }

  if (!text) return;
  await runTurn(link, child, text);
  // Slack has no Today tab: a message about today also gets the Today card, with its Done / Not today buttons.
  if (mentionsToday(text)) await sendTodayCard(link.dmChannelId, child.id, child.firstName);
}

/** Whether a parent's message is about today — "today", "today's", "todays". Exported for tests. */
export function mentionsToday(text: string): boolean {
  return /\btoday(?:['’]?s)?\b/i.test(text);
}

/** One chat turn: a "thinking" message straight away, replaced by the reply (or its job's placeholder). */
async function runTurn(link: ChannelLink, child: FamilyChild, text: string): Promise<void> {
  const thinking = await postMessage(link.dmChannelId, { text: '⏳ Thinking…' });

  const result = await runChatTurn({
    childId: child.id,
    familyId: link.familyId,
    childFirstName: child.firstName,
    profileId: link.profileId,
    content: text,
    since: new Date(Date.now() - HISTORY_WINDOW_MS).toISOString(),
    channel: 'slack',
  });

  if (!result.ok) {
    await updateMessage(thinking.channel, thinking.ts, plainMessage('Sorry — I couldn’t answer that just now. Please try again in a moment.'));
    return;
  }

  // Recorded before delivering, so a job that finishes quickly edits this same Slack message.
  const reply = await updateStoredMessage(result.assistantMessage.id, { externalRef: { channel: thinking.channel, ts: thinking.ts } });
  await deliverToSlack(reply);
}

/** A school report sent to the bot — dropped into the DM, or through the Upload report form (modals.ts). */
export async function handleReportFile(link: ChannelLink, child: FamilyChild, fileId: string): Promise<void> {
  const info = await fileInfo(fileId);
  if (!REPORT_TYPES.has(info.mimetype)) {
    await postMessage(link.dmChannelId, plainMessage('I can read school reports sent as a PDF, or a JPEG or PNG photo.'));
    return;
  }
  if (info.size > REPORT_MAX_BYTES) {
    await postMessage(link.dmChannelId, plainMessage('That file is over 20MB — please send a smaller copy of the report.'));
    return;
  }

  try {
    const file = await downloadFile(info);
    const { pendingMessage } = await attachReportToChat({ childId: child.id, familyId: link.familyId, file, channel: 'slack' });
    // The report pipeline updates this placeholder at each stage (chat/pipeline-updates.ts → deliverIfSlack).
    await deliverToSlack(pendingMessage, { dmChannelId: link.dmChannelId });
  } catch (err) {
    if (err instanceof ConsentError) {
      await postMessage(
        link.dmChannelId,
        linkButtonMessage(`Before I can read ${child.firstName}’s reports, please allow report analysis in NurtureOS.`, 'Open NurtureOS', `${appUrl()}/children/${child.id}`),
      );
      return;
    }
    if (err instanceof IngestValidationError) {
      await postMessage(link.dmChannelId, plainMessage(err.message));
      return;
    }
    throw err;
  }
}

// ---------- buttons ----------

export interface ButtonClick {
  teamId: string;
  userId: string;
  dmChannelId: string;
  responseUrl: string;
  payload: ButtonPayload;
  /** The blocks of the message the button was on — to take its buttons away once used. */
  messageBlocks: SlackBlock[];
}

/** The message a button was on, without its buttons, plus a line saying what was chosen. */
function withoutButtons(blocks: SlackBlock[], chosen: string): { text: string; blocks: SlackBlock[] } {
  return {
    text: chosen,
    blocks: [...blocks.filter(b => b.type !== 'actions'), { type: 'context', elements: [{ type: 'mrkdwn', text: `→ ${chosen}` }] }],
  };
}

export async function handleButtonClick(click: ButtonClick): Promise<void> {
  const link = await getLinkBySlackUser(click.teamId, click.userId);
  if (!link) {
    await respond(click.responseUrl, { text: 'Send me any message to get started with NurtureOS.', replace_original: false, response_type: 'ephemeral' });
    return;
  }

  // The child named in the button must be one of this parent's — the value is
  // only as trustworthy as the message it was on.
  const children = await listFamilyChildren(link.familyId);
  const child = children.find(c => c.id === click.payload.c);
  if (!child) {
    await respond(click.responseUrl, { text: 'That child isn’t on your NurtureOS account.', replace_original: false, response_type: 'ephemeral' });
    return;
  }

  const payload = click.payload;
  switch (payload.kind) {
    case 'pick_child': {
      await setActiveChild(link.id, child.id);
      await respond(click.responseUrl, { replace_original: true, text: `Now talking about ${child.firstName}.`, blocks: plainMessage(`Now talking about *${child.firstName}*. Type *switch* any time to change.`).blocks });
      return;
    }

    case 'activity': {
      // Every scheduled activity is a goal's now (docs/specs/14-remove-old-plans.md);
      // a button left on an old plan card finds nothing to mark and says so.
      const marked = await setGoalActivityDayStatus(payload.a, payload.status);
      if (!marked) {
        await respond(click.responseUrl, { text: 'That activity isn’t on today’s list, so there’s nothing to change.', replace_original: false, response_type: 'ephemeral' });
        return;
      }
      // Rebuilt from the database, so the card shows the day as it now stands.
      await respond(click.responseUrl, { replace_original: true, ...(await buildTodayCard(child.id, child.firstName)) });
      return;
    }

    case 'text': {
      await respond(click.responseUrl, { replace_original: true, ...withoutButtons(click.messageBlocks, payload.t) });
      await handleInboundMessage({ teamId: click.teamId, userId: click.userId, dmChannelId: link.dmChannelId, text: payload.t, fileIds: [] }, { childId: child.id });
      return;
    }

    case 'action': {
      await respond(click.responseUrl, { replace_original: true, ...withoutButtons(click.messageBlocks, ACTION_LABEL[payload.action]) });
      await runAction(link, child, payload.action, payload.p);
      return;
    }
  }
}

/** A chat button (lib/chat-actions.ts) — the same server actions the app's buttons call. */
async function runAction(link: ChannelLink, child: FamilyChild, action: MessageAction, proposalId?: string): Promise<void> {
  if (child.id !== link.activeChildId) await setActiveChild(link.id, child.id);
  const target = childFor(link, child);

  let result: ChatActionResult;
  switch (action) {
    case 'see_today':
      await sendTodayCard(link.dmChannelId, child.id, child.firstName);
      return;
    case 'upload_report':
      await postMessage(link.dmChannelId, plainMessage(`Send ${child.firstName}’s school report here — a PDF, or a clear photo of each page.`));
      return;
    case 'set_goals':
      // A button tap can open a form, but this action arrives without one to
      // open — so it posts the Choose goals button (docs/specs/13-chosen-goals-only.md).
      await postMessage(link.dmChannelId, setGoalsMessage(child.id, child.firstName));
      return;
    case 'build_plan':
    case 'build_plan_anyway':
      result = await buildPlanFromChat(target);
      break;
    case 'apply_goal_changes':
    case 'keep_goals':
      if (!proposalId) {
        await postMessage(link.dmChannelId, plainMessage('That preview has expired — ask me again and I’ll work it out afresh.'));
        return;
      }
      result = action === 'apply_goal_changes' ? await applyGoalProposal(target, proposalId) : await keepGoals(target, proposalId);
      break;
    case 'checkpoint_yes':
    case 'checkpoint_partly':
    case 'checkpoint_not_yet':
      // The button's id field carries the cycle here (format.ts messageButtons).
      if (!proposalId) return;
      result = await answerCheckpoint(target, proposalId, action);
      break;
  }

  if (!result.ok) {
    await postMessage(link.dmChannelId, plainMessage(result.error));
    return;
  }
  await deliverToSlack(result.assistantMessage, { dmChannelId: link.dmChannelId });
}

/**
 * Says hello once a parent's existing account is linked to Slack — by the
 * connect route, or matched by email (`existingAccount`).
 */
export async function sendWelcome(link: ChannelLink, opts: { existingAccount?: boolean } = {}): Promise<void> {
  const connected = opts.existingAccount ? 'Connected to your NurtureOS account ✅' : 'Connected ✅';
  const children = await listFamilyChildren(link.familyId);
  if (children.length === 0) {
    await postMessage(link.dmChannelId, plainMessage(connected));
    await postMessage(link.dmChannelId, welcomeMessage());
    return;
  }
  const child = await resolveActiveChild(link, children);
  if (!child) {
    await postMessage(link.dmChannelId, childPickerMessage(`${connected} Which child would you like to talk about first?`, children));
    return;
  }
  await postMessage(link.dmChannelId, plainMessage(`${connected} We’re talking about *${child.firstName}*. Every morning I’ll send today’s activities here.\n\n${HELP}`));
  if (!(await getGoals(child.id, { statuses: ['active'] })).length) await postMessage(link.dmChannelId, setGoalsMessage(child.id, child.firstName));
}
