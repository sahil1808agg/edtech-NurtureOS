'use client';

import { useState } from 'react';
import { AutoRefresh } from '../../../components/AutoRefresh';

/**
 * "What next?" on the Report & plan tab once a report has findings: the
 * parent asks for long-term goals (POST /api/children/[id]/goals — the same
 * request as the button under the findings message in chat). The goals job
 * takes a minute or two, so after a successful request the page refreshes
 * itself until the goals list replaces this card.
 */
export function SetGoals({ childId, findingCount }: { childId: string; findingCount: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);

  async function request() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/children/${childId}/goals`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? `Could not set up goals (${res.status})`);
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
        <p className="text-sm">Setting up long-term goals — this takes a minute or two. They’ll appear here.</p>
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-[var(--accent)] p-4">
      <p className="text-sm font-medium">What next?</p>
      <p className="mt-1 text-sm text-[var(--muted)]">
        Turn the {findingCount} finding{findingCount === 1 ? '' : 's'} from the report into long-term goals — what to work
        on over the coming months, each with activities that build up step by step.
      </p>

      {error && <p className="mt-2 text-xs text-red-600" role="alert">{error}</p>}

      <button
        type="button"
        onClick={request}
        disabled={busy}
        className="mt-3 rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {busy ? 'Starting…' : 'Set long-term goals'}
      </button>
    </div>
  );
}
