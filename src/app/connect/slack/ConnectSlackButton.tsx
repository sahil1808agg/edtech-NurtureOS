'use client';

import { useState } from 'react';

/** The confirm step of connecting Slack — POSTs the bot's token while signed in. */
export function ConnectSlackButton({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function connect() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/channels/slack/link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    setBusy(false);
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error ?? 'Could not connect Slack.');
      return;
    }
    setDone(true);
  }

  if (done) {
    return <p className="text-sm" role="status">Connected ✅ Head back to Slack — I’ve sent you a message there.</p>;
  }

  return (
    <div className="space-y-2">
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      <button
        type="button" onClick={connect} disabled={busy}
        className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {busy ? 'Connecting…' : 'Connect Slack'}
      </button>
    </div>
  );
}
