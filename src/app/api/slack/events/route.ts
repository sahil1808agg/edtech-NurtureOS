import { NextResponse, after } from 'next/server';
import { verifyRequest } from '../../../../server/channels/slack/verify';
import { markEventSeen } from '../../../../server/db/channel-links';
import { handleInboundMessage, handleAppHomeOpened } from '../../../../server/channels/slack/inbound';

export const runtime = 'nodejs';
// A chat turn can run for a while after Slack has been answered (see after() below).
export const maxDuration = 300;

interface SlackMessageEvent {
  type: string;
  channel_type?: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  channel?: string;
  text?: string;
  files?: Array<{ id: string }>;
}

/**
 * Slack Events API: a parent's DM to the NurtureOS bot (docs/specs/11-slack-channel.md §4),
 * or the parent opening the bot (app_home_opened, docs/specs/12-slack-first.md §1).
 * Slack wants a 200 within 3 seconds or it retries, and a chat turn takes
 * longer — so the request is checked and acknowledged here, and the turn runs
 * in after(), once the response has gone. Retries are dropped by event_id.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!verifyRequest(request, rawBody)) return NextResponse.json({ error: 'Bad signature' }, { status: 401 });

  const body = JSON.parse(rawBody) as { type: string; challenge?: string; team_id?: string; event_id?: string; event?: SlackMessageEvent };

  // Slack's one-off check when the request URL is saved in the app's settings.
  if (body.type === 'url_verification') return NextResponse.json({ challenge: body.challenge });
  if (body.type !== 'event_callback' || !body.event || !body.event_id || !body.team_id) return new NextResponse(null, { status: 200 });

  const event = body.event;

  // The parent opened the bot (docs/specs/12-slack-first.md §1): make their account so the welcome is waiting.
  if (event.type === 'app_home_opened') {
    if (!event.user || !event.channel || !(await markEventSeen(body.event_id))) return new NextResponse(null, { status: 200 });
    const identity = { teamId: body.team_id, userId: event.user, dmChannelId: event.channel };
    after(async () => {
      try {
        await handleAppHomeOpened(identity);
      } catch (err) {
        console.error('[slack/events] app_home_opened failed:', err);
      }
    });
    return new NextResponse(null, { status: 200 });
  }

  // Only a person's own DM messages — not the bot's replies, edits or deletions. A file
  // sent with or without a comment arrives as subtype file_share.
  const isDm = event.type === 'message' && event.channel_type === 'im';
  const fromPerson = !event.bot_id && (!event.subtype || event.subtype === 'file_share');
  if (!isDm || !fromPerson || !event.user || !event.channel) return new NextResponse(null, { status: 200 });

  if (!(await markEventSeen(body.event_id))) return new NextResponse(null, { status: 200 });

  const message = {
    teamId: body.team_id,
    userId: event.user,
    dmChannelId: event.channel,
    text: event.text ?? '',
    fileIds: (event.files ?? []).map(f => f.id),
  };
  after(async () => {
    try {
      await handleInboundMessage(message);
    } catch (err) {
      console.error('[slack/events] handling message failed:', err);
    }
  });

  return new NextResponse(null, { status: 200 });
}
