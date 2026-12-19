import Link from 'next/link';
import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { getParentWeeklyMinutes, ageMonthsFromDob } from '../../../../../server/db/plans';
import { weeklyCapacity, maxActiveGoals } from '../../../../../server/goals/capacity';
import { isFindingArea } from '../../../../../lib/finding-areas';
import { GoalSetupForm, type SetupSuggestion } from './GoalSetupForm';

export const dynamic = 'force-dynamic';

/**
 * Goal setup — the first step after adding a child (docs/specs/10-goals-first.md).
 * The parent ticks goals suggested as typical for the child's age, grade and
 * board, adds their own, and sets them; no report needed. A child who already
 * has goals goes straight to the Report & plan tab.
 */
export default async function GoalSetupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) redirect('/signin');

  const { data: child } = await db
    .from('children')
    .select('id, family_id, first_name, dob, goal_suggestions_error')
    .eq('id', id)
    .eq('family_id', user.familyId)
    .maybeSingle();
  if (!child) return <main className="max-w-2xl"><p className="text-sm">Child not found.</p></main>;

  const [{ count: goalCount }, { data: suggestions }, weeklyMinutes] = await Promise.all([
    db.from('child_goals').select('id', { count: 'exact', head: true }).eq('child_id', id).eq('status', 'active'),
    db.from('goal_suggestions').select('id, title, area, reason').eq('child_id', id).eq('status', 'suggested').order('position'),
    getParentWeeklyMinutes(child.family_id),
  ]);
  if ((goalCount ?? 0) > 0) redirect(`/children/${id}/plan`);

  const maxGoals = maxActiveGoals(weeklyCapacity(ageMonthsFromDob(child.dob), weeklyMinutes));
  const offered: SetupSuggestion[] = (suggestions ?? [])
    .filter((s) => isFindingArea(s.area))
    .map((s) => ({ id: s.id, title: s.title, area: s.area, reason: s.reason }));

  return (
    <main className="max-w-2xl">
      <h2 className="text-lg font-semibold tracking-tight">What would you like {child.first_name} to work on?</h2>
      <p className="mt-1 text-sm text-[var(--muted)]">
        Pick from goals that suit {child.first_name}’s age and class, or add your own. We’ll build activities for each
        one — you can upload a school report later to see how {child.first_name} is doing against them.
      </p>

      <GoalSetupForm
        childId={id}
        firstName={child.first_name}
        suggestions={offered}
        suggestionsError={child.goal_suggestions_error ?? null}
        maxGoals={maxGoals}
      />

      <p className="mt-8 text-xs text-[var(--muted)]">
        Rather start from a school report?{' '}
        <Link href={`/children/${id}/plan`} className="underline">Skip for now and upload one</Link>.
      </p>
    </main>
  );
}
