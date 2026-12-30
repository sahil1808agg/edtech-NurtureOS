/**
 * A thin wrapper over the few Slack Web API methods NurtureOS uses — plain
 * fetch with the bot token, no SDK. Every method returns Slack's JSON and
 * throws when `ok` is false, so callers see the Slack error code.
 * See docs/specs/11-slack-channel.md.
 */

/** Slack Block Kit blocks — loosely typed; format.ts builds them. */
export type SlackBlock = Record<string, unknown>;

function botToken(): string {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error('SLACK_BOT_TOKEN is not set');
  return token;
}

export function slackConfigured(): boolean {
  return Boolean(process.env.SLACK_BOT_TOKEN && process.env.SLACK_SIGNING_SECRET);
}

async function call<T = Record<string, unknown>>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${botToken()}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { ok: boolean; error?: string } & T;
  if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error ?? res.status}`);
  return json;
}

/** Read methods such as users.info ignore JSON bodies — their arguments go form-encoded. */
async function callForm<T = Record<string, unknown>>(method: string, args: Record<string, string>): Promise<T> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${botToken()}` },
    body: new URLSearchParams(args).toString(),
  });
  const json = (await res.json()) as { ok: boolean; error?: string } & T;
  if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error ?? res.status}`);
  return json;
}

export interface SlackMessage {
  /** Notification and fallback text — also what shows when blocks can't. */
  text: string;
  blocks?: SlackBlock[];
}

export async function postMessage(channel: string, message: SlackMessage): Promise<{ channel: string; ts: string }> {
  const res = await call<{ channel: string; ts: string }>('chat.postMessage', { channel, ...message, unfurl_links: false });
  return { channel: res.channel, ts: res.ts };
}

export async function updateMessage(channel: string, ts: string, message: SlackMessage): Promise<void> {
  await call('chat.update', { channel, ts, ...message });
}

/** Replaces (or adds to) the message a button was clicked on, via the interaction's response_url — no token needed. */
export async function respond(responseUrl: string, message: SlackMessage & { replace_original?: boolean; response_type?: 'ephemeral' | 'in_channel' }): Promise<void> {
  const res = await fetch(responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  if (!res.ok) throw new Error(`Slack response_url failed: ${res.status}`);
}

export interface SlackUser {
  id: string;
  /** The parent's full name in Slack, else their display name. */
  name: string | null;
  /** Confirmed by Slack; null when the workspace hides emails (needs users:read.email). */
  email: string | null;
  isBot: boolean;
}

interface SlackUserJson {
  id: string;
  is_bot?: boolean;
  real_name?: string;
  profile?: { display_name?: string; real_name?: string; email?: string };
}

export async function usersInfo(userId: string): Promise<SlackUser> {
  const res = await callForm<{ user: SlackUserJson }>('users.info', { user: userId });
  return slackUserFrom(res.user);
}

/** users.info's user as a SlackUser. Exported for tests. */
export function slackUserFrom(user: SlackUserJson): SlackUser {
  const name = user.profile?.real_name || user.real_name || user.profile?.display_name || null;
  const email = user.profile?.email?.trim().toLowerCase() || null;
  return { id: user.id, name, email, isBot: Boolean(user.is_bot) };
}

export interface SlackFileInfo {
  id: string;
  name: string;
  mimetype: string;
  size: number;
  url_private_download?: string;
  url_private?: string;
}

export async function fileInfo(fileId: string): Promise<SlackFileInfo> {
  const res = await callForm<{ file: SlackFileInfo }>('files.info', { file: fileId });
  return res.file;
}

/** Opens a form (modal). `triggerId` comes from the click and expires 3s after it. */
export async function viewsOpen(triggerId: string, view: SlackBlock): Promise<void> {
  await call('views.open', { trigger_id: triggerId, view });
}

/** Downloads a file shared in a DM — url_private needs the bot token (and files:read). */
export async function downloadFile(file: SlackFileInfo): Promise<File> {
  const url = file.url_private_download ?? file.url_private;
  if (!url) throw new Error(`Slack file ${file.id} has no download url`);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${botToken()}` } });
  if (!res.ok) throw new Error(`downloading Slack file ${file.id}: ${res.status}`);
  const bytes = await res.arrayBuffer();
  return new File([bytes], file.name, { type: file.mimetype });
}
