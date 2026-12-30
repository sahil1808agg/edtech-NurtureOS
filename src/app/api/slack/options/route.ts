import { NextResponse } from 'next/server';
import { verifyRequest } from '../../../../server/channels/slack/verify';
import { AREA_ACTION_ID } from '../../../../server/channels/slack/modals';
import { getLinkBySlackUser } from '../../../../server/db/channel-links';
import { autocompletePlaces } from '../../../../server/places/autocomplete';

export const runtime = 'nodejs';

interface BlockSuggestionPayload {
  type: string;
  action_id?: string;
  value?: string;
  team?: { id: string };
  user?: { id: string; team_id?: string };
}

/** Slack caps an option's text at 75 characters; the place id is the value, and the full address is looked up on submit. */
const OPTION_TEXT_MAX = 75;

/**
 * Options for the Add a child form's Area field — Slack calls this as the
 * parent types (interactivity's message_menu_options_url,
 * docs/specs/12-slack-first.md §3). Places is billed per request, so only a
 * signed request from a linked parent gets a lookup.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!verifyRequest(request, rawBody)) return NextResponse.json({ error: 'Bad signature' }, { status: 401 });

  let payload: BlockSuggestionPayload;
  try {
    payload = JSON.parse(new URLSearchParams(rawBody).get('payload') ?? '');
  } catch {
    return NextResponse.json({ error: 'Bad payload' }, { status: 400 });
  }

  const none = NextResponse.json({ options: [] });
  if (payload.type !== 'block_suggestion' || payload.action_id !== AREA_ACTION_ID) return none;

  const teamId = payload.team?.id ?? payload.user?.team_id;
  if (!teamId || !payload.user?.id || !(await getLinkBySlackUser(teamId, payload.user.id))) return none;

  try {
    const suggestions = await autocompletePlaces(payload.value ?? '');
    return NextResponse.json({
      options: suggestions.map(s => ({
        text: { type: 'plain_text', text: s.text.length > OPTION_TEXT_MAX ? `${s.text.slice(0, OPTION_TEXT_MAX - 1)}…` : s.text },
        value: s.placeId,
      })),
    });
  } catch (err) {
    console.error('[slack/options] area lookup failed:', err);
    return none;
  }
}
