import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signs the "Connect your NurtureOS account" link the bot sends to a Slack
 * user it doesn't know yet. The token says which Slack user (and DM) is
 * asking; the parent then confirms in the app while signed in, which is
 * what proves the account side. Same shape as email/action-token.ts.
 * See docs/specs/11-slack-channel.md.
 */
export interface SlackLinkPayload {
  teamId: string;
  userId: string;
  dmChannelId: string;
  /** Unix seconds. */
  exp: number;
}

/** Half an hour: long enough to sign in, short enough that a forwarded link goes stale. */
const TTL_SECONDS = 30 * 60;

function secret(): string {
  const value = process.env.SLACK_LINK_TOKEN_SECRET;
  if (!value) throw new Error('SLACK_LINK_TOKEN_SECRET is not set');
  return value;
}

function sign(body: string): string {
  return createHmac('sha256', secret()).update(body).digest('base64url');
}

export function signSlackLinkToken(input: Omit<SlackLinkPayload, 'exp'>, now = Date.now()): string {
  const payload: SlackLinkPayload = { ...input, exp: Math.floor(now / 1000) + TTL_SECONDS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

/** The payload if the signature is valid and it hasn't expired, otherwise null. */
export function verifySlackLinkToken(token: string, now = Date.now()): SlackLinkPayload | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;

  const a = Buffer.from(mac);
  const b = Buffer.from(sign(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: SlackLinkPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof payload.exp !== 'number' || now / 1000 > payload.exp) return null;
  if (!payload.teamId || !payload.userId || !payload.dmChannelId) return null;
  return payload;
}
