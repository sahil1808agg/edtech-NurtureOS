import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../../lib/db/server';
import { getSlackLinkForProfile } from '../../server/db/channel-links';
import { SlackSettings } from './SlackSettings';

export const dynamic = 'force-dynamic';

/** Account settings — for now, the apps a parent can use NurtureOS from (docs/specs/11-slack-channel.md §7). */
export default async function SettingsPage() {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) redirect('/signin?next=/settings');

  const link = await getSlackLinkForProfile(user.id);
  const appId = process.env.SLACK_APP_ID;
  const openUrl = link && appId ? `slack://app?team=${link.externalTeamId}&id=${appId}` : null;

  return (
    <main className="max-w-2xl space-y-8">
      <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
      <section>
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">Connected apps</h2>
        <div className="mt-3 rounded-lg border border-[var(--border)] p-4">
          <SlackSettings connected={Boolean(link)} dailyPush={link?.dailyPushEnabled ?? true} openUrl={openUrl} />
        </div>
      </section>
    </main>
  );
}
