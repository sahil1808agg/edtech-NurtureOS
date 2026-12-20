import { redirect } from 'next/navigation';
import Link from 'next/link';
import { routeClient, currentUser } from '../../../lib/db/server';
import { verifySlackLinkToken } from '../../../server/channels/slack/link-token';
import { getLinkBySlackUser } from '../../../server/db/channel-links';
import { ConnectSlackButton } from './ConnectSlackButton';

export const dynamic = 'force-dynamic';

/**
 * Where the bot's "Connect NurtureOS" button lands (docs/specs/11-slack-channel.md §7).
 * The token says which Slack user is asking; being signed in here says which
 * parent. Linking only happens on the button press (a POST), so a link
 * preview fetching this page changes nothing.
 */
export default async function ConnectSlackPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = '' } = await searchParams;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/connect/slack?token=${token}`)}`);

  const payload = verifySlackLinkToken(token);
  if (!payload) {
    return (
      <main className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Connect Slack</h1>
        <p className="text-sm">This link has expired. Send the NurtureOS bot any message in Slack to get a fresh one.</p>
      </main>
    );
  }

  const existing = await getLinkBySlackUser(payload.teamId, payload.userId);
  if (existing && existing.profileId === user.id) {
    return (
      <main className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Slack is connected</h1>
        <p className="text-sm">This Slack account is already connected to NurtureOS. Head back to Slack and say hello.</p>
        <Link href="/settings" className="text-sm underline">Connected apps</Link>
      </main>
    );
  }
  if (existing) {
    return (
      <main className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Connect Slack</h1>
        <p className="text-sm">This Slack account is already connected to a different NurtureOS account. Disconnect it there first.</p>
      </main>
    );
  }

  return (
    <main className="max-w-md space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">Connect Slack</h1>
      <p className="text-sm">
        Chat with NurtureOS from Slack and get each morning’s activities there. Anyone who can use this Slack account will be able
        to see and change your children’s plans, so only connect your own.
      </p>
      <ConnectSlackButton token={token} />
    </main>
  );
}
