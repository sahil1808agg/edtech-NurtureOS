import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { verifySlackLinkToken } from '../../../../../server/channels/slack/link-token';
import { createSlackLink, getLinkBySlackUser, getSlackLinkForProfile, setDailyPush, deleteLink } from '../../../../../server/db/channel-links';
import { sendWelcome } from '../../../../../server/channels/slack/inbound';

export const runtime = 'nodejs';

/**
 * POST   { token }            — links the bot's Slack user to the signed-in parent (/connect/slack).
 * PATCH  { dailyPush: bool }  — turns the morning card on or off (/settings).
 * DELETE                      — disconnects Slack (/settings).
 * See docs/specs/11-slack-channel.md §7.
 */
export async function POST(request: Request) {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const payload = verifySlackLinkToken(typeof body?.token === 'string' ? body.token : '');
  if (!payload) return NextResponse.json({ error: 'This link has expired. Message the bot in Slack for a fresh one.' }, { status: 400 });

  const existing = await getLinkBySlackUser(payload.teamId, payload.userId);
  if (existing && existing.profileId !== user.id) {
    return NextResponse.json({ error: 'This Slack account is connected to a different NurtureOS account.' }, { status: 409 });
  }

  const { data: children } = await db.from('children').select('id').eq('family_id', user.familyId);
  const link = await createSlackLink({
    profileId: user.id,
    familyId: user.familyId,
    teamId: payload.teamId,
    userId: payload.userId,
    dmChannelId: payload.dmChannelId,
    activeChildId: children?.length === 1 ? (children[0].id as string) : null,
  });

  try {
    await sendWelcome(link);
  } catch (err) {
    // Linked either way; the parent's next message gets a normal reply.
    console.error('[channels/slack/link] welcome message failed:', err);
  }

  return NextResponse.json({ ok: true });
}

export async function PATCH(request: Request) {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const link = await getSlackLinkForProfile(user.id);
  if (!link) return NextResponse.json({ error: 'Slack is not connected' }, { status: 404 });

  const body = await request.json().catch(() => null);
  if (typeof body?.dailyPush !== 'boolean') return NextResponse.json({ error: 'dailyPush must be true or false' }, { status: 400 });

  await setDailyPush(link.id, body.dailyPush);
  return NextResponse.json({ ok: true });
}

export async function DELETE() {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const link = await getSlackLinkForProfile(user.id);
  if (link) await deleteLink(link.id);
  return NextResponse.json({ ok: true });
}
