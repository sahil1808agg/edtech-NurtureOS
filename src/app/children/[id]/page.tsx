import Link from 'next/link';
import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../../../lib/db/server';
import { getScheduleForDay, todayISODate } from '../../../server/db/schedule';
import { TodayActivityList } from '../../../components/TodayActivityList';
import { JourneySteps, type JourneyStep } from '../../../components/JourneySteps';
import { AutoRefresh } from '../../../components/AutoRefresh';
import { loadChildJourney, REPORT_STAGE } from './journey';

export const dynamic = 'force-dynamic';

/**
 * Today tab — the end of the parent journey and where they work from each
 * day. Until there is a plan to work from it shows the journey itself
 * (child added → set goals → plan → Today) with the next step to take.
 * The child header and tabs come from ./layout.tsx.
 */
export default async function TodayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) redirect('/signin');

  const journey = await loadChildJourney(db, id, user.familyId);
  const planTab = `/children/${id}/plan`;

  if (!journey.planReady) {
    const latest = journey.reports[0];

    // Goals come first, then a school report so the plan starts at the
    // child's level — recommended, not required (docs/specs/10-goals-first.md).
    // A child who uploaded a report before goals can still set them from its
    // findings on the Report & plan tab.
    let goalsDetail = 'Pick from goals that suit their age and class, or add your own.';
    if (!journey.hasGoals && journey.hasPublishedReport) goalsDetail += ' You can also set them from the report’s findings on the Report & plan tab.';

    const uploaded = journey.reports.length > 0;
    const reportDetail = journey.reportInProgress && latest
      ? `${REPORT_STAGE[latest.status] ?? 'Working on it'}. The page updates itself as it moves along.`
      : 'Recommended — so the plan starts at their current level. We show what they’re good at and where they need more work for each goal.';

    const planDetail = journey.planError
      ? journey.planError
      : journey.hasGoals && journey.hasPublishedReport
        ? 'Your goals and report are in. Build a plan for the next few weeks on the Report & plan tab — it starts from what the report shows.'
        : journey.hasGoals
          ? 'You can also build one without a report — activities then start at what’s typical for their age.'
          : 'Once goals are set, we build a few weeks of activities for them.';

    const steps: JourneyStep[] = [
      { label: 'Add your child', state: 'done' },
      {
        label: 'Set goals',
        state: journey.hasGoals ? 'done' : 'current',
        detail: journey.hasGoals ? undefined : goalsDetail,
        action: journey.hasGoals ? undefined : { href: `/children/${id}/goals/setup`, label: 'Set goals' },
      },
      {
        label: 'Upload a school report',
        state: uploaded ? 'done' : journey.hasGoals ? 'current' : 'todo',
        detail: !uploaded || journey.reportInProgress ? reportDetail : undefined,
        // Nothing to click while it's being read — AutoRefresh below moves the page along.
        action: journey.hasGoals && !uploaded ? { href: planTab, label: 'Upload a report' } : undefined,
      },
      {
        label: 'Build a plan',
        // Current once the report is in; before that it's the fallback, still reachable.
        state: journey.hasGoals && uploaded && !journey.reportInProgress ? 'current' : 'todo',
        detail: planDetail,
        action: journey.hasGoals && !journey.reportInProgress ? { href: planTab, label: uploaded ? 'Build a plan' : 'Build without a report' } : undefined,
      },
      { label: 'Try a few activities each day', state: 'todo' },
    ];

    return (
      <main className="max-w-2xl">
        <AutoRefresh active={journey.reportInProgress} />
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">Getting started</h2>
        <div className="mt-4">
          <JourneySteps steps={steps} />
        </div>
      </main>
    );
  }

  // Today is what the plan's schedule puts on today's date (db/schedule.ts) —
  // not the whole plan, which lives on the Report & plan tab. Skipped items
  // drop off; done ones stay, ticked.
  const schedule = await getScheduleForDay(id);
  const todays = (schedule?.activities ?? []).filter((a) => a.dayStatus !== 'skipped');
  const doneCount = todays.filter((a) => a.dayStatus === 'done').length;
  const finished = schedule?.endsOn != null && schedule.endsOn < todayISODate();
  const unscheduled = schedule != null && schedule.endsOn == null;
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <main className="max-w-2xl">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">Today · {today}</h2>
        <Link href={planTab} className="shrink-0 text-xs underline">See the full plan</Link>
      </div>

      {journey.planError && (
        <p className="mt-3 rounded-lg border border-[var(--border)] p-3 text-sm" role="status">
          {journey.planError}
        </p>
      )}

      {finished ? (
        <div className="mt-3 rounded-lg border border-[var(--border)] p-4">
          <p className="text-sm font-medium">This plan has finished.</p>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {schedule?.source === 'goals'
              ? 'Ready for the next few weeks? Plan the next cycle for your goals.'
              : 'Ready for the next two weeks? Build a new plan from the latest report.'}
          </p>
          <Link href={planTab} className="mt-3 inline-block rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white">
            Get a new plan
          </Link>
        </div>
      ) : unscheduled ? (
        <>
          {/* The schedule is built in the background after the plan is approved (plan.schedule job). */}
          <AutoRefresh active />
          <p className="mt-3 text-sm text-[var(--muted)]">Putting together today’s list…</p>
        </>
      ) : (
        <>
          {todays.length > 0 && (
            <p className="mt-1 text-xs text-[var(--muted)]">
              {doneCount === todays.length ? 'All done for today — nice work.' : `${doneCount} of ${todays.length} done`}
            </p>
          )}
          <TodayActivityList
            activities={todays}
            childId={id}
            emptyMessage="Nothing scheduled for today — a rest day."
          />
        </>
      )}

      <p className="mt-6 text-xs text-[var(--muted)]">
        Want something different? <Link href={`/children/${id}/chat`} className="underline">Ask in chat</Link>
        {' '}— e.g. “make today’s activities shorter”.
      </p>
    </main>
  );
}
