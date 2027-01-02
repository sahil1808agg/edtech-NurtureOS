'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

type Action = 'done' | 'snooze' | 'remove';

/**
 * Actions for a single goal activity (docs/specs/09-goals-and-cycles.md). On
 * the Today tab (mode "today"): Done / Not today, which act on today's
 * scheduled entry only, plus Remove. On the Report & plan tab (mode "plan")
 * only Remove: there's no "today" to mark there. Everything goes to
 * /api/goal-activities/[id]; Remove refills that goal's cycle and reschedules
 * on the server.
 */
export function TodayActivityActions({
  activityId,
  childId,
  mode = 'today',
}: {
  activityId: string;
  childId: string;
  mode?: 'today' | 'plan';
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removedNote, setRemovedNote] = useState<string | null>(null);

  async function patch(body: Record<string, unknown>) {
    const res = await fetch(`/api/goal-activities/${activityId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? `Could not save (${res.status})`);
    }
  }

  async function markDone() {
    setBusy('done');
    setError(null);
    try {
      await patch({ today: 'done' });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  }

  async function notToday() {
    setBusy('snooze');
    setError(null);
    try {
      await patch({ today: 'skipped' });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('remove');
    setError(null);
    try {
      await patch({ removed: true });
      setRemovedNote('Removed — the rest of this goal’s plan has been adjusted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  }

  if (removedNote) {
    return <p className="mt-3 text-xs text-[var(--muted)]">{removedNote}</p>;
  }

  return (
    <div className="mt-3">
      <div className="flex items-center gap-3">
        {mode === 'today' && (
          <>
            <button type="button" onClick={markDone} disabled={busy !== null} className="text-xs font-medium underline disabled:opacity-50">
              {busy === 'done' ? 'Saving…' : 'Done'}
            </button>
            <button type="button" onClick={notToday} disabled={busy !== null} className="text-xs underline disabled:opacity-50">
              {busy === 'snooze' ? 'Saving…' : 'Not today'}
            </button>
          </>
        )}
        <button type="button" onClick={remove} disabled={busy !== null} className="text-xs text-red-600 underline disabled:opacity-50">
          {busy === 'remove' ? 'Removing…' : 'Remove'}
        </button>
      </div>
      {error && <p className="mt-1.5 text-xs text-red-600" role="alert">{error}</p>}
    </div>
  );
}
