import Link from 'next/link';
import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../lib/db/server';
import { DeleteChildButton } from './children/DeleteChildButton';

export const dynamic = 'force-dynamic';

/** What the parent is told at each pipeline stage, in plain language. */
const STAGE_LABEL: Record<string, string> = {
  uploaded: 'Reading the report',
  extracted: 'Matching skills',
  normalised: 'Looking for patterns',
  analysed: 'Checking against the teacher’s comments',
  in_review: 'Waiting for a person to review',
  published: 'Ready',
  held: 'Not enough to go on',
  failed: 'Could not be read',
};

export default async function Home() {
  const db = await routeClient();
  const user = await currentUser(db);

  if (!user) {
    return (
      <main className="max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">
          Understand your child’s school report
        </h1>
        <p className="mt-3 text-[var(--muted)]">
          Upload a report and we turn it into a small number of findings, each traceable to the
          exact cell it came from. Every finding is checked by a person before you see it, and we
          say so plainly when a report does not contain enough to draw a conclusion.
        </p>
        <div className="mt-6 flex items-center gap-4">
          <Link
            href="/signup"
            className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white"
          >
            Create an account
          </Link>
          <Link href="/signin" className="text-sm underline">Sign in</Link>
        </div>
      </main>
    );
  }

  // Scoped explicitly to the caller's family. RLS is deliberately wider for ops
  // (`... OR is_ops()`) so the review console can cross families — but this is
  // the parent view, and for a reviewer it must mean their own family.
  const [{ data: children }, { data: reports }, { data: plans }, { data: goals }, { data: cycles }] = await Promise.all([
    db.from('children').select('id, first_name, grade').eq('family_id', user.familyId).order('first_name'),
    db
      .from('reports')
      .select('id, child_id, status, term_label, created_at')
      .eq('family_id', user.familyId)
      .order('created_at', { ascending: false }),
    db.from('plans').select('id, child_id, cycle_no, status').eq('family_id', user.familyId),
    db.from('child_goals').select('child_id').eq('family_id', user.familyId).eq('status', 'active'),
    db.from('goal_cycles').select('child_id').eq('family_id', user.familyId).eq('status', 'active'),
  ]);

  // One child: their workspace is home — there's nothing to choose between.
  if ((children ?? []).length === 1) redirect(`/children/${children![0].id}`);

  const reportsByChild = new Map<string, NonNullable<typeof reports>>();
  for (const r of reports ?? []) {
    const list = reportsByChild.get(r.child_id) ?? [];
    list.push(r);
    reportsByChild.set(r.child_id, list);
  }

  // Goals come first (docs/specs/10-goals-first.md): a running cycle is a
  // ready plan. Children still on an old plan (before goals) count it too.
  const childrenWithGoals = new Set((goals ?? []).map((g) => g.child_id));
  const childrenWithReadyPlan = new Set([
    ...(cycles ?? []).map((c) => c.child_id),
    ...(plans ?? [])
      .filter((p) => !childrenWithGoals.has(p.child_id) && (p.status === 'approved' || p.status === 'published'))
      .map((p) => p.child_id),
  ]);

  return (
    <main className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Your children</h1>

      {(children ?? []).length === 0 ? (
        <div className="mt-6">
          <p className="text-sm text-[var(--muted)]">
            Add your child to get started. We ask for consent at the same time — nothing is
            analysed without it.
          </p>
          <Link
            href="/children/new"
            className="mt-4 inline-block rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white"
          >
            Add a child
          </Link>
        </div>
      ) : (
        <>
          <ul className="mt-6 space-y-3">
            {(children ?? []).map((c) => {
              const childReports = reportsByChild.get(c.id) ?? [];
              const planLabel = childrenWithReadyPlan.has(c.id)
                ? 'plan ready'
                : childrenWithGoals.has(c.id)
                  ? 'goals set'
                  : 'no goals yet';
              const latest = childReports[0];
              return (
                <li key={c.id} className="rounded-lg border border-[var(--border)] p-4">
                  <div className="flex items-baseline justify-between gap-4">
                    <Link href={`/children/${c.id}`} className="text-sm font-medium underline">
                      {c.first_name}
                    </Link>
                    <span className="shrink-0 text-xs text-[var(--muted)]">
                      {childReports.length} report{childReports.length === 1 ? '' : 's'} ·{' '}
                      {planLabel}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    {c.grade}
                    {latest
                      ? ` · latest: ${latest.term_label ?? 'report'} — ${STAGE_LABEL[latest.status] ?? latest.status}`
                      : ' · no reports yet'}
                  </p>
                  <div className="mt-3 flex justify-end">
                    <DeleteChildButton childId={c.id} name={c.first_name} />
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="mt-6">
            <Link href="/children/new" className="text-sm underline">Add another child</Link>
          </div>
        </>
      )}
    </main>
  );
}
