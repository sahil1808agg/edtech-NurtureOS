'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AutoRefresh } from '../../../../../components/AutoRefresh';
import { FINDING_AREA_LABEL, type FindingArea } from '../../../../../lib/finding-areas';

export interface SetupSuggestion {
  id: string;
  title: string;
  area: FindingArea;
  reason: string;
}

/**
 * Goal setup's picker: tick suggested goals, add your own, then "Set these
 * goals" (POST /api/children/[id]/goals with `chosen`). Asks for suggestions
 * on first load when there are none, and refreshes until they arrive. No
 * more than maxGoals can be picked — what fits the child's week
 * (goals/capacity.ts).
 */
export function GoalSetupForm({
  childId,
  firstName,
  suggestions,
  suggestionsError,
  maxGoals,
}: {
  childId: string;
  firstName: string;
  suggestions: SetupSuggestion[];
  suggestionsError: string | null;
  maxGoals: number;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [own, setOwn] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);
  // "Suggest different goals": the first suggestion shown when it was asked —
  // the old list stays on screen until the new one replaces it.
  const [replacing, setReplacing] = useState<string | null>(null);

  const waiting = suggestions.length === 0 && !suggestionsError;
  const isReplacing = replacing !== null && suggestions[0]?.id === replacing && !suggestionsError;
  const count = picked.size + own.length;
  const full = count >= maxGoals;

  async function requestSuggestions() {
    setRequesting(true);
    setError(null);
    const res = await fetch(`/api/children/${childId}/goal-suggestions`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    setRequesting(false);
    // 409: already on its way — keep waiting for it.
    if (!res.ok && res.status !== 409) {
      setError(body.error ?? `Could not suggest goals (${res.status})`);
      return;
    }
    setPicked(new Set());
    if (suggestions.length) setReplacing(suggestions[0].id);
    router.refresh();
  }

  // First visit: nothing suggested yet, so ask once.
  useEffect(() => {
    if (waiting && !asked.current) {
      asked.current = true;
      void requestSuggestions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (!full) next.add(id);
      return next;
    });
  }

  function addOwn(e: React.FormEvent) {
    e.preventDefault();
    const title = draft.trim();
    if (!title || full) return;
    if (!own.some((t) => t.toLowerCase() === title.toLowerCase())) setOwn([...own, title]);
    setDraft('');
  }

  async function submit() {
    setSubmitting(true);
    setError(null);
    const chosen = [
      ...suggestions.filter((s) => picked.has(s.id)).map((s) => ({ suggestionId: s.id })),
      ...own.map((title) => ({ title })),
    ];
    const res = await fetch(`/api/children/${childId}/goals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chosen }),
    });
    const body = await res.json().catch(() => ({}));
    setSubmitting(false);
    if (!res.ok) {
      setError(body.error ?? `Could not set goals (${res.status})`);
      return;
    }
    setQueued(true);
  }

  if (queued) {
    return (
      <div className="mt-6 rounded-lg border border-[var(--border)] p-4" role="status">
        {/* The page moves on to the Report & plan tab once the goals are saved. */}
        <AutoRefresh active />
        <p className="text-sm font-medium">Setting up {firstName}’s goals…</p>
        <p className="mt-1 text-sm text-[var(--muted)]">
          We’re writing activities for each goal — this takes a minute or two. You’ll be taken to them when they’re ready.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-6">
      <AutoRefresh active={waiting || isReplacing} />

      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">Suggested goals</h3>
        {suggestions.length > 0 && (
          <button type="button" onClick={requestSuggestions} disabled={requesting || isReplacing} className="shrink-0 text-xs underline disabled:opacity-50">
            {requesting || isReplacing ? 'Finding different goals…' : 'Suggest different goals'}
          </button>
        )}
      </div>

      {waiting ? (
        <p className="mt-3 text-sm text-[var(--muted)]">Finding goals that suit {firstName}’s age and class…</p>
      ) : suggestions.length === 0 ? (
        <div className="mt-3 rounded-lg border border-[var(--border)] p-4">
          <p className="text-sm">{suggestionsError}</p>
          <p className="mt-1 text-xs text-[var(--muted)]">You can still add your own goals below.</p>
          <button type="button" onClick={requestSuggestions} disabled={requesting} className="mt-2 text-sm underline disabled:opacity-50">
            {requesting ? 'Trying…' : 'Try again'}
          </button>
        </div>
      ) : (
        <ul className="mt-3 space-y-2">
          {suggestions.map((s) => {
            const on = picked.has(s.id);
            const disabled = !on && full;
            return (
              <li key={s.id}>
                <label
                  className={`flex gap-3 rounded-lg border p-3 ${on ? 'border-[var(--accent)]' : 'border-[var(--border)]'} ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
                >
                  <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(s.id)} className="mt-1" />
                  <span>
                    <span className="block text-sm font-medium">{s.title}</span>
                    <span className="mt-0.5 block text-xs text-[var(--muted)]">
                      {FINDING_AREA_LABEL[s.area]} · {s.reason}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <h3 className="mt-6 text-sm font-medium uppercase tracking-wide text-[var(--muted)]">Your own goals</h3>
      {own.length > 0 && (
        <ul className="mt-3 space-y-2">
          {own.map((title) => (
            <li key={title} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--accent)] p-3">
              <span className="text-sm font-medium">{title}</span>
              <button type="button" onClick={() => setOwn(own.filter((t) => t !== title))} className="shrink-0 text-xs underline">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={addOwn} className="mt-3 flex gap-2">
        <label htmlFor="own-goal" className="sr-only">Add your own goal</label>
        <input
          id="own-goal" value={draft} maxLength={120} disabled={full}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="e.g. Learn to swim, speak more Hindi at home"
          className="w-full rounded border border-[var(--border)] bg-transparent px-3 py-2 text-sm disabled:opacity-50"
        />
        <button
          type="submit" disabled={!draft.trim() || full}
          className="shrink-0 rounded border border-[var(--border)] px-3 py-2 text-sm disabled:opacity-50"
        >
          Add
        </button>
      </form>

      <p className="mt-6 text-xs text-[var(--muted)]">
        Up to {maxGoals} goal{maxGoals === 1 ? '' : 's'} fit{maxGoals === 1 ? 's' : ''} {firstName}’s week.{' '}
        {full ? 'Untick one to choose another.' : `${count} chosen.`}
      </p>

      {error && <p className="mt-2 text-sm text-red-600" role="alert">{error}</p>}

      <button
        type="button" onClick={submit} disabled={submitting || count === 0}
        className="mt-3 rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {submitting ? 'Setting goals…' : 'Set these goals'}
      </button>
    </div>
  );
}
