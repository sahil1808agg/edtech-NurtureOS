'use client';

import { useState } from 'react';
import { AutoRefresh } from '../../../components/AutoRefresh';

/**
 * A "what next?" card on the Report & plan tab that starts a background job
 * on request — setting long-term goals (POST /api/children/[id]/goals) or
 * building the plan from them (POST /api/children/[id]/cycles), the same
 * requests as the buttons under the matching chat messages. Both jobs take a
 * minute or two, so after a successful request the page refreshes itself
 * until the result replaces this card.
 */
export function NextStepCard({
  childId,
  endpoint,
  title,
  description,
  buttonLabel,
  queuedText,
}: {
  childId: string;
  endpoint: 'goals' | 'cycles';
  title: string;
  description: string;
  buttonLabel: string;
  queuedText: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);

  async function request() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/children/${childId}/${endpoint}`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? `Request failed (${res.status})`);
        return;
      }
      setQueued(true);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  }

  if (queued) {
    return (
      <div className="mt-3 rounded-lg border border-[var(--border)] p-4">
        <AutoRefresh active intervalMs={8000} />
        <p className="text-sm">{queuedText}</p>
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-[var(--accent)] p-4">
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-sm text-[var(--muted)]">{description}</p>

      {error && <p className="mt-2 text-xs text-red-600" role="alert">{error}</p>}

      <button
        type="button"
        onClick={request}
        disabled={busy}
        className="mt-3 rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {busy ? 'Starting…' : buttonLabel}
      </button>
    </div>
  );
}
