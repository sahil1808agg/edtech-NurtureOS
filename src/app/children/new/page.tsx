'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LocationAutocomplete, type PickedLocation } from './LocationAutocomplete';
import { BOARD_LABEL } from '../../../lib/boards';

export default function NewChildPage() {
  const router = useRouter();
  const [firstName, setFirstName] = useState('');
  const [dob, setDob] = useState('');
  const [grade, setGrade] = useState('');
  const [board, setBoard] = useState('');
  const [location, setLocation] = useState<PickedLocation | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);

    const res = await fetch('/api/children', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName, dob, grade, consent,
        board: board || null,
        address: location?.address ?? null,
        lat: location?.lat ?? null,
        lng: location?.lng ?? null,
        placeId: location?.placeId ?? null,
      }),
    });

    const body = await res.json().catch(() => ({}));
    setBusy(false);

    if (!res.ok) {
      setError(body.error ?? `Could not add your child (${res.status})`);
      return;
    }

    // Next step of the journey: choose what they'll work on (docs/specs/10-goals-first.md).
    router.push(`/children/${body.childId}/goals/setup`);
    router.refresh();
  }

  return (
    <main className="max-w-lg">
      <h1 className="text-xl font-semibold tracking-tight">Add your child</h1>
      <p className="mt-2 text-sm text-[var(--muted)]">
        We need their age and class to judge whether a finding is age-appropriate, and to pitch
        activities correctly.
      </p>

      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="firstName" className="block text-sm">First name</label>
          <input
            id="firstName" required value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            className="mt-1 w-full rounded border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label htmlFor="dob" className="block text-sm">Date of birth</label>
          <input
            id="dob" type="date" required value={dob}
            onChange={(e) => setDob(e.target.value)}
            className="mt-1 w-full rounded border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label htmlFor="grade" className="block text-sm">Class or grade</label>
          <input
            id="grade" required value={grade} placeholder="EYP3, Grade 1, Year 2…"
            onChange={(e) => setGrade(e.target.value)}
            className="mt-1 w-full rounded border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label htmlFor="board" className="block text-sm">School board</label>
          <select
            id="board" value={board}
            onChange={(e) => setBoard(e.target.value)}
            className="mt-1 w-full rounded border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
          >
            <option value="">Not sure</option>
            {Object.entries(BOARD_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <p className="mt-1.5 text-xs text-[var(--muted)]">
            Optional — helps us suggest goals that match what they’re learning at school.
          </p>
        </div>

        <div>
          <LocationAutocomplete onChange={setLocation} />
          <p className="mt-1.5 text-xs text-[var(--muted)]">
            Optional — pick the exact address or area so we can suggest real nearby classes and
            activities. Skip it and home activities still work.
          </p>
        </div>

        <div className="rounded-lg border border-[var(--border)] p-4">
          <label htmlFor="consent" className="flex gap-3 text-sm">
            <input
              id="consent" type="checkbox" checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I am {firstName || 'this child'}’s parent or guardian, and I consent to their school
              reports being analysed to produce findings and a home learning plan.
            </span>
          </label>
          <p className="mt-3 text-xs text-[var(--muted)]">
            Nothing is processed without this. You can withdraw it at any time, and we will stop.
            We never screen for or name a medical or developmental condition.
          </p>
        </div>

        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

        <button
          type="submit" disabled={busy || !consent}
          className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Adding…' : 'Add child'}
        </button>
      </form>
    </main>
  );
}
