'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/** Slack's row under Connected apps: status, the morning card toggle, and disconnect. */
export function SlackSettings({ connected, dailyPush, openUrl }: { connected: boolean; dailyPush: boolean; openUrl: string | null }) {
  const router = useRouter();
  const [push, setPush] = useState(dailyPush);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(method: 'PATCH' | 'DELETE', body?: object): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/channels/slack/link', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    setBusy(false);
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      setError(json?.error ?? 'Something went wrong. Please try again.');
      return false;
    }
    return true;
  }

  async function togglePush() {
    if (await send('PATCH', { dailyPush: !push })) setPush(!push);
  }

  async function disconnect() {
    if (await send('DELETE')) router.refresh();
  }

  if (!connected) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium">Slack</p>
        <p className="text-sm text-[var(--muted)]">
          Chat with NurtureOS and get each morning’s activities in Slack. Open the NurtureOS app in your Slack workspace and send it
          any message — if your Slack email is the same as this account’s, it connects automatically.
          A different Slack email gets a separate NurtureOS account.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-sm font-medium">Slack <span className="font-normal text-[var(--muted)]">· connected</span></p>
        {openUrl && <a href={openUrl} className="text-sm underline">Open in Slack</a>}
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={push} onChange={togglePush} disabled={busy} />
        Send today’s activities every morning
      </label>

      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

      <button type="button" onClick={disconnect} disabled={busy} className="text-sm underline disabled:opacity-50">
        Disconnect Slack
      </button>
    </div>
  );
}
