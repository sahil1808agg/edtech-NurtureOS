import { NextResponse, after } from 'next/server';
import { verifyRequest } from '../../../../server/channels/slack/verify';
import { decodeButton, ADD_CHILD_ACTION_ID } from '../../../../server/channels/slack/format';
import { handleButtonClick, handleAddChildClick } from '../../../../server/channels/slack/inbound';
import type { SlackBlock } from '../../../../server/channels/slack/client';

export const runtime = 'nodejs';
export const maxDuration = 300;

interface BlockActionsPayload {
  type: string;
  team?: { id: string };
  user?: { id: string };
  channel?: { id: string };
  response_url?: string;
  message?: { blocks?: SlackBlock[] };
  actions?: Array<{ action_id: string; value?: string }>;
}

/**
 * Slack interactivity: a parent tapping a button on one of the bot's
 * messages — Done / Not today on the Today card, a chat next-step button, the
 * child picker (docs/specs/11-slack-channel.md §4). Acknowledged at once;
 * the work runs in after() and answers through the payload's response_url.
 * Link buttons (Connect, Open in NurtureOS) also land here and need only the ack.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!verifyRequest(request, rawBody)) return NextResponse.json({ error: 'Bad signature' }, { status: 401 });

  const form = new URLSearchParams(rawBody);
  let payload: BlockActionsPayload;
  try {
    payload = JSON.parse(form.get('payload') ?? '');
  } catch {
    return NextResponse.json({ error: 'Bad payload' }, { status: 400 });
  }

  if (payload.type !== 'block_actions' || !payload.team || !payload.user || !payload.channel || !payload.response_url) {
    return new NextResponse(null, { status: 200 });
  }

  if (payload.actions?.[0]?.action_id === ADD_CHILD_ACTION_ID) {
    const responseUrl = payload.response_url;
    after(async () => {
      try {
        await handleAddChildClick({ responseUrl });
      } catch (err) {
        console.error('[slack/interactions] add child click failed:', err);
      }
    });
    return new NextResponse(null, { status: 200 });
  }

  const button = decodeButton(payload.actions?.[0]?.value);
  if (!button) return new NextResponse(null, { status: 200 });

  const click = {
    teamId: payload.team.id,
    userId: payload.user.id,
    dmChannelId: payload.channel.id,
    responseUrl: payload.response_url,
    payload: button,
    messageBlocks: payload.message?.blocks ?? [],
  };
  after(async () => {
    try {
      await handleButtonClick(click);
    } catch (err) {
      console.error('[slack/interactions] handling click failed:', err);
    }
  });

  return new NextResponse(null, { status: 200 });
}
