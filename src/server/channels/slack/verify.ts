import { createHmac, timingSafeEqual } from 'node:crypto';

/** Slack's own guidance: refuse requests more than five minutes old, so a captured one can't be replayed later. */
const MAX_AGE_SECONDS = 5 * 60;

/**
 * Checks a request really came from Slack: an HMAC-SHA256 of
 * `v0:{timestamp}:{raw body}` with the app's signing secret, compared in
 * constant time. Must be given the raw body, before any parsing.
 * https://api.slack.com/authentication/verifying-requests-from-slack
 */
export function verifySlackRequest(
  rawBody: string,
  headers: { timestamp: string | null; signature: string | null },
  secret = process.env.SLACK_SIGNING_SECRET,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !headers.timestamp || !headers.signature) return false;

  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > MAX_AGE_SECONDS) return false;

  const expected = `v0=${createHmac('sha256', secret).update(`v0:${headers.timestamp}:${rawBody}`).digest('hex')}`;
  const a = Buffer.from(headers.signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** verifySlackRequest with the headers read off a Request. */
export function verifyRequest(request: Request, rawBody: string): boolean {
  return verifySlackRequest(rawBody, {
    timestamp: request.headers.get('x-slack-request-timestamp'),
    signature: request.headers.get('x-slack-signature'),
  });
}
