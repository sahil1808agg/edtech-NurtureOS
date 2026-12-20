import { ConsentError } from '../../consent/policy.js';
import { IngestValidationError } from '../../reports/ingest.js';
import { updateMessage as updateStoredMessage } from '../../db/messages.js';
import { getLinkBySlackUser, listFamilyChildren, setActiveChild, type ChannelLink, type FamilyChild } from '../../db/channel-links.js';
import { setActivityDayStatus } from '../../db/schedule.js';
import { setGoalActivityDayStatus } from '../../db/goal-schedule.js';
import { runChatTurn } from '../../chat/turn.js';
import { attachReportToChat } from '../../chat/attachments.js';
import { setGoalsFromChat, buildPlanFromChat, applyGoalProposal, keepGoals, type ChatActionChild, type ChatActionResult } from '../../chat/actions.js';
import { ACTION_LABEL, type MessageAction } from '../../../lib/chat-actions.js';
import { postMessage, updateMessage, respond, fileInfo, downloadFile, type SlackBlock } from './client.js';
import { plainMessage, linkButtonMessage, childPickerMessage, type ButtonPayload } from './format.js';
import { signSlackLinkToken } from './link-token.js';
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
const REPORT_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const REPORT_MAX_BYTES = 20 * 1024 * 1024;

const HELP = [
  'I’m NurtureOS — ask me anything about your child’s goals, plan or school report, here just like in the app.',
  '• *today* — today’s activities',
  '• *switch* — talk about a different child',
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

async function sendConnectPrompt(message: InboundMessage): Promise<void> {
  const token = signSlackLinkToken({ teamId: message.teamId, userId: message.userId, dmChannelId: message.dmChannelId });
  await postMessage(
    message.dmChannelId,
    linkButtonMessage(
      'Hi! To chat about your child here, connect this Slack account to NurtureOS. You’ll be asked to sign in, then it’s one tap.',
      'Connect NurtureOS',
      `${appUrl()}/connect/slack?token=${encodeURIComponent(token)}`,
    ),
  );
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
  const link = await getLinkBySlackUser(message.teamId, message.userId);
  if (!link) return sendConnectPrompt(message);

  const children = await listFamilyChildren(link.familyId);
  if (children.length === 0) {
    await postMessage(link.dmChannelId, linkButtonMessage('Add your child in NurtureOS first — then we can talk about them here.', 'Add a child', `${appUrl()}/children/new`));
    return;
  }

  const text = message.text.trim();
  const command = text.toLowerCase().replace(/[.!?]+$/, '');

  if (command === 'help') {
    await postMessage(link.dmChannelId, plainMessage(HELP));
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

async function handleReportFile(link: ChannelLink, child: FamilyChild, fileId: string): Promise<void> {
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
    await respond(click.responseUrl, { text: 'Connect your NurtureOS account first — send me any message to get the link.', replace_original: false, response_type: 'ephemeral' });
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
      const marked =
        payload.src === 'goal'
          ? await setGoalActivityDayStatus(payload.a, payload.status)
          : await setActivityDayStatus(payload.a, payload.status);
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
    case 'update_goals':
      result = await setGoalsFromChat(target);
      break;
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
  }

  if (!result.ok) {
    await postMessage(link.dmChannelId, plainMessage(result.error));
    return;
  }
  await deliverToSlack(result.assistantMessage, { dmChannelId: link.dmChannelId });
}

/** Used by the connect route once a parent links: says hello in the DM they came from. */
export async function sendWelcome(link: ChannelLink): Promise<void> {
  const children = await listFamilyChildren(link.familyId);
  const child = await resolveActiveChild(link, children);
  if (!child && children.length > 1) {
    await postMessage(link.dmChannelId, childPickerMessage('Connected ✅ Which child would you like to talk about first?', children));
    return;
  }
  const about = child ? ` We’re talking about *${child.firstName}*.` : '';
  await postMessage(link.dmChannelId, plainMessage(`Connected ✅${about} Every morning I’ll send today’s activities here.\n\n${HELP}`));
}
