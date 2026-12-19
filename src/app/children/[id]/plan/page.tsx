import Link from 'next/link';
import { redirect } from 'next/navigation';
import { routeClient, currentUser } from '../../../../lib/db/server';
import { getCurrentPlan } from '../../../../server/db/plans';
import { getPlanScheduleByActivity, todayISODate } from '../../../../server/db/schedule';
import { TodayActivityActions } from '../../../../components/TodayActivityActions';
import { AutoRefresh } from '../../../../components/AutoRefresh';
import { RequestPlan } from '../RequestPlan';
import { NextStepCard } from '../NextStepCard';
import { UploadForm } from './UploadForm';
import { loadChildJourney, REPORT_STAGE } from '../journey';
import { groupFindingsByArea, FINDING_AREA_LABEL, isFindingArea } from '../../../../lib/finding-areas';
import { goalEvidence, GOAL_EVIDENCE_LABEL, type GoalEvidenceStatus } from '../../../../server/goals/goal-evidence';

export const dynamic = 'force-dynamic';

/**
 * Report & plan tab — the middle of the parent journey: the child's goals and
 * the plan built from them, with an optional report showing strengths and
 * gaps against each goal (docs/specs/10-goals-first.md). Goals lead; a child
 * still on an old plan (from before goals) sees that plan first.
 */
export default async function ReportAndPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) redirect('/signin');

  const journey = await loadChildJourney(db, id, user.familyId);
  const { reports, plans, shownPlan, planReady } = journey;

  // Findings live under a report, so they are listed by the report that
  // produced them rather than as a separate pile (only the latest report is
  // listed — see shownReports below).
  const publishedReportIds = reports.filter((r) => r.status === 'published').map((r) => r.id);
  const { data: sets } = publishedReportIds.length
    ? await db
        .from('finding_sets')
        .select('id, report_id, honesty_path, created_at')
        .in('report_id', publishedReportIds)
        .eq('status', 'published')
        .order('created_at', { ascending: false })
    : { data: [] };

  const setByReport = new Map((sets ?? []).map((s) => [s.report_id, s]));
  const setIds = (sets ?? []).map((s) => s.id);
  const { data: findings } = setIds.length
    ? await db
        .from('findings')
        .select('id, kind, area, statement, finding_set_id')
        .in('finding_set_id', setIds)
        .eq('excluded', false)
    : { data: [] };

  type FindingRow = { id: string; kind: string; area: string | null; statement: string; finding_set_id: string };
  const findingsBySet = new Map<string, FindingRow[]>();
  for (const f of findings ?? []) {
    const list = findingsBySet.get(f.finding_set_id) ?? [];
    list.push(f);
    findingsBySet.set(f.finding_set_id, list);
  }

  // The plan is built from the most recent published set only (see
  // getTargetFindings), so the counts offered to the parent must describe that
  // set — not every finding this child has ever had — or the button would
  // promise activities from findings it will never look at.
  const latestSetId = (sets ?? [])[0]?.id ?? null;
  const allFindingIds = (findings ?? []).filter((f) => f.finding_set_id === latestSetId).map((f) => f.id);

  const { data: responses } = allFindingIds.length
    ? await db.from('parent_finding_responses').select('finding_id, response').in('finding_id', allFindingIds)
    : { data: [] };

  const rejectedCount = (responses ?? []).filter((r) => r.response === 'doesnt_match').length;
  const usableCount = allFindingIds.length - rejectedCount;
  const unreviewedCount = allFindingIds.length - (responses ?? []).length;

  const planInFlight = plans.some((p) => p.status === 'draft' || p.status === 'in_review');
  const currentPlan = planReady ? await getCurrentPlan(id) : null;

  // The plan is the whole two-week set; each activity shows which days the
  // schedule puts it on and how many of those are done. The day-by-day list
  // itself is the Today tab's job.
  const scheduleByActivity = currentPlan ? await getPlanScheduleByActivity(currentPlan.planId) : new Map();
  const allDays = [...scheduleByActivity.values()].flat().map((d) => d.day).sort();
  const todayDate = todayISODate();
  const shortDate = (iso: string, withWeekday = false) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
      ...(withWeekday ? { weekday: 'short' as const } : {}),
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  const planRange = allDays.length ? `${shortDate(allDays[0])} – ${shortDate(allDays[allDays.length - 1])}` : null;

  // Long-term goals and their plan (docs/specs/09-goals-and-cycles.md). No
  // goals yet: link to goal setup, and offer to set them from the report's
  // findings if there are any. Goals set:
  // each active goal with its running cycle (focus, dates, activities,
  // sessions done), "Build a plan" for active goals without one, and the
  // goals coming up later. Read through the RLS client, so only this
  // family's rows come back.
  const [{ data: goals }, { data: cycles }, { data: goalActivities }] = await Promise.all([
    db.from('child_goals').select('id, title, area, status').eq('child_id', id).eq('status', 'active').order('position'),
    db
      .from('goal_cycles')
      .select('id, goal_id, start_date, end_date, focus, checkpoint, cycle_activities(goal_activity_id, times_per_week)')
      .eq('child_id', id)
      .eq('status', 'active'),
    db.from('goal_activities').select('id, title, instructions, kind, estimated_minutes, status').eq('child_id', id),
  ]);
  const cycleIds = (cycles ?? []).map((c) => c.id);
  const { data: goalDays } = cycleIds.length
    ? await db.from('plan_activity_days').select('goal_activity_id, status').in('cycle_id', cycleIds)
    : { data: [] };

  const activityById = new Map((goalActivities ?? []).map((a) => [a.id, a]));
  const cycleByGoal = new Map((cycles ?? []).map((c) => [c.goal_id, c]));
  const areaLabel = (area: string) => (isFindingArea(area) ? FINDING_AREA_LABEL[area] : 'Other');
  const activeGoals = (goals ?? []).filter((g) => g.status === 'active');
  // Only as many goals as fit the week are set; developing areas left without
  // one are named, so the parent knows they're not forgotten.
  // Strengths and gaps against each goal (docs/specs/10-goals-first.md §6):
  // the latest report's findings, minus any the parent said don't match,
  // matched to goals by area.
  const rejectedIds = new Set((responses ?? []).filter((r) => r.response === 'doesnt_match').map((r) => r.finding_id));
  const reportFindings = (findings ?? []).filter((f) => f.finding_set_id === latestSetId && !rejectedIds.has(f.id));
  const evidence = goalEvidence(activeGoals, reportFindings);
  const uncoveredAreas = evidence.uncoveredGrowthAreas.map(areaLabel);
  const goalsWithoutPlan = activeGoals.filter((g) => !cycleByGoal.has(g.id));
  // A published report with findings to pitch the plan at.
  const hasReportFindings = latestSetId !== null && allFindingIds.length > 0;

  const chipClass: Record<GoalEvidenceStatus, string> = {
    needs_work: 'border-[var(--accent)] text-[var(--accent)]',
    going_well: 'border-[var(--border)] text-[var(--foreground)]',
    no_evidence: 'border-[var(--border)] text-[var(--muted)]',
  };

  // The goals themselves, as one list — what the child is working towards
  // over the coming months. Once a report is in, each shows what it says
  // about the goal. Their activities are in the plan section below.
  const goalRow = (g: (typeof activeGoals)[number]) => {
    const cycle = cycleByGoal.get(g.id);
    const ev = latestSetId ? evidence.byGoal.get(g.id) : undefined;
    return (
      <li key={g.id} className="p-4">
        <div className="flex items-baseline justify-between gap-4">
          <p className="text-[10px] font-medium uppercase tracking-wide text-[var(--muted)]">{areaLabel(g.area)}</p>
          {ev && (
            <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${chipClass[ev.status]}`}>
              {GOAL_EVIDENCE_LABEL[ev.status]}
            </span>
          )}
        </div>
        <h3 className="mt-0.5 text-sm font-medium">{g.title}</h3>
        <p className="mt-1 text-xs text-[var(--muted)]">
          {cycle ? `Current cycle: ${shortDate(cycle.start_date)} – ${shortDate(cycle.end_date)}` : 'No plan for this goal yet.'}
        </p>
        {ev && ev.strengths.length + ev.growth.length > 0 && (
          <ul className="mt-2 space-y-1">
            {[...ev.growth, ...ev.strengths].map((f) => (
              <li key={f.id} className="text-xs">
                <span className="mr-2 text-[var(--muted)]">{f.kind === 'strength' ? 'Strength' : 'Developing'}</span>
                <Link href={`/findings/${f.id}`} className="underline decoration-dotted">{f.statement}</Link>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  };

  // One goal's share of the plan: its current cycle's focus and activities.
  const goalPlanCard = (g: (typeof activeGoals)[number]) => {
    const cycle = cycleByGoal.get(g.id);
    if (!cycle) return null;
    return (
      <li key={g.id} className="rounded-lg border border-[var(--border)] p-4">
        <p className="text-[10px] font-medium uppercase tracking-wide text-[var(--muted)]">Goal · {areaLabel(g.area)}</p>
        <h3 className="mt-0.5 text-sm font-medium">{g.title}</h3>
        <p className="mt-1 text-xs text-[var(--muted)]">
          {shortDate(cycle.start_date)} – {shortDate(cycle.end_date)} · Focus: {cycle.focus}
        </p>
        <ul className="mt-3 space-y-3">
          {(cycle.cycle_activities ?? []).map((ca) => {
            const a = activityById.get(ca.goal_activity_id);
            if (!a || a.status !== 'active') return null;
            const days = (goalDays ?? []).filter((d) => d.goal_activity_id === a.id);
            const done = days.filter((d) => d.status === 'done').length;
            return (
              <li key={a.id} className="border-t border-[var(--border)] pt-3">
                <div className="flex items-baseline justify-between gap-4">
                  <p className="text-sm">{a.title}</p>
                  {a.estimated_minutes != null && <span className="shrink-0 text-xs text-[var(--muted)]">~{a.estimated_minutes} min</span>}
                </div>
                <p className="mt-1 text-xs text-[var(--muted)]">{a.instructions}</p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  {a.kind === 'local' ? 'An outing, once a week' : `${ca.times_per_week}× a week`} · done {done} of {days.length}
                </p>
                <TodayActivityActions activityId={a.id} childId={id} mode="plan" source="goal" />
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-xs">
          <span className="text-[var(--muted)]">At the end, check:</span> {cycle.checkpoint}
        </p>
      </li>
    );
  };

  const goalsSection =
    goals && goals.length > 0 ? (
      <>
        <section>
          <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">Long-term goals</h2>
          <p className="mt-1 text-xs text-[var(--muted)]">
            What your child is working towards over the coming months.
            {latestSetId ? ' Each shows what the latest report says about it.' : ''}
          </p>
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {activeGoals.map(goalRow)}
          </ul>
          {uncoveredAreas.length > 0 && (
            <p className="mt-3 text-xs text-[var(--muted)]">
              The report shows {uncoveredAreas.join(', ')} still developing, but no goal covers{' '}
              {uncoveredAreas.length === 1 ? 'it' : 'them'} yet — these goals are what fits in a week. One is added when a goal is
              achieved, or <Link href={`/children/${id}/chat`} className="underline">ask in chat</Link> to swap one in.
            </p>
          )}
          {/* With no report yet, the report comes first so the plan starts at
              the child's level (docs/specs/10-goals-first.md); building
              without one stays available as the second choice. */}
          {goalsWithoutPlan.length > 0 && !hasReportFindings && (
            <div className="mt-3 rounded-lg border border-[var(--accent)] p-5">
              <p className="text-sm font-medium">Next: upload a school report</p>
              {journey.reportInProgress ? (
                <p className="mt-1 text-sm text-[var(--muted)]">
                  Your report is being read. Once it’s ready, each goal shows what your child is good at and where they need
                  more work, and you can build the plan from that.
                </p>
              ) : (
                <>
                  <p className="mt-1 text-sm text-[var(--muted)]">
                    So the plan starts at your child’s current level: we’ll show what they’re good at and where they need more
                    work for each goal, then build the plan from that.
                  </p>
                  <div className="mt-4">
                    <UploadForm childId={id} compact />
                  </div>
                </>
              )}
            </div>
          )}
          {goalsWithoutPlan.length > 0 && (
            <NextStepCard
              childId={id}
              endpoint="cycles"
              title={hasReportFindings ? 'Build a plan' : 'No report to hand?'}
              description={`Plan the next few weeks for ${
                goalsWithoutPlan.length === activeGoals.length ? 'your goals' : 'the goals without a plan yet'
              } — a few activities each, sized to the time your child has in a week${
                hasReportFindings ? ', starting from what the report shows.' : '. Without a report, activities start at what’s typical for their age.'
              }`}
              buttonLabel={hasReportFindings ? 'Build a plan' : 'Build a plan without a report'}
              queuedText="Building the plan — this takes a minute or two. It’ll appear here."
            />
          )}
        </section>

        {cycleIds.length > 0 && (
          <section>
            <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">This cycle’s plan</h2>
            <p className="mt-1 text-xs text-[var(--muted)]">
              Each goal’s activities for its current cycle. Each day’s share is on the{' '}
              <Link href={`/children/${id}`} className="underline">Today</Link> tab.
            </p>
            <ul className="mt-3 space-y-3">{activeGoals.map(goalPlanCard)}</ul>
          </section>
        )}
      </>
    ) : (
      <section>
        <div className="rounded-lg border border-[var(--accent)] p-5">
          <p className="text-sm font-medium">Set goals</p>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Choose what your child works towards — from goals that suit their age and class, or your own. A plan is built
            from them; a report is optional.
          </p>
          <Link
            href={`/children/${id}/goals/setup`}
            className="mt-4 inline-block rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white"
          >
            Set goals
          </Link>
        </div>
        {/* Report uploaded before goals: they can also come straight from its findings. */}
        {allFindingIds.length > 0 && (
          <NextStepCard
            childId={id}
            endpoint="goals"
            title="Or set them from the report"
            description={`Turn the ${usableCount} finding${usableCount === 1 ? '' : 's'} from the report into long-term goals — what to work on over the coming months, each with activities that build up step by step.`}
            buttonLabel="Set goals from the report"
            queuedText="Setting up long-term goals — this takes a minute or two. They’ll appear here."
          />
        )}
      </section>
    );

  // Only the latest report is shown — older ones (and their findings) are
  // superseded, and chat, goals and plans all work from the latest published
  // set anyway. While the newest upload is still being read, or failed, the
  // latest published report stays visible under it so its findings don't
  // disappear mid-upload. Older reports aren't deleted; /reports/[id] still
  // opens them.
  const latestPublished = reports.find((r) => r.status === 'published');
  const shownReports =
    reports.length === 0 ? [] : [reports[0], ...(latestPublished && latestPublished.id !== reports[0].id ? [latestPublished] : [])];

  const reportsSection = (
    <section>
      <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">
        {shownReports.length > 1 ? 'Reports' : 'Report'}
      </h2>

      {reports.length === 0 ? (
        <div className="mt-3 rounded-lg border border-[var(--accent)] p-5">
          <p className="text-sm font-medium">Upload a school report</p>
          <p className="mt-1 text-sm text-[var(--muted)]">
            We read it, pull out what was actually assessed, and turn it into a few findings — each
            traceable to where it came from. We show strengths and gaps against your goals, and your next plan uses them.
          </p>
          <div className="mt-4">
            <UploadForm childId={id} />
          </div>
        </div>
      ) : (
        <>
          <ul className="mt-3 space-y-3">
            {shownReports.map((r) => {
              const set = setByReport.get(r.id);
              const list = set ? findingsBySet.get(set.id) ?? [] : [];
              return (
                <li key={r.id} className="rounded-lg border border-[var(--border)] p-4">
                  <div className="flex items-baseline justify-between gap-4">
                    <Link href={`/reports/${r.id}`} className="text-sm font-medium underline">
                      {r.term_label ?? 'Report'}
                      {r.academic_year ? ` (${r.academic_year})` : ''}
                    </Link>
                    <span className="shrink-0 text-xs text-[var(--muted)]">{REPORT_STAGE[r.status] ?? r.status}</span>
                  </div>

                  {set?.honesty_path && (
                    <p className="mt-2 text-xs text-[var(--muted)]">Not enough in this report to draw a conclusion.</p>
                  )}

                  {list.length > 0 && (
                    <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
                      {groupFindingsByArea(list).map(({ area, findings: group }) => (
                        <div key={area ?? 'none'}>
                          {/* Findings saved before areas existed have none — no heading for those. */}
                          {area && (
                            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-[var(--muted)]">
                              {FINDING_AREA_LABEL[area]}
                            </p>
                          )}
                          <ul className="space-y-1.5">
                            {group.map((f) => (
                              <li key={f.id} className="text-xs">
                                <span className="mr-2 text-[var(--muted)]">{f.kind === 'strength' ? 'Strength' : 'Developing'}</span>
                                <Link href={`/findings/${f.id}`} className="underline decoration-dotted">{f.statement}</Link>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          <details className="mt-3 rounded-lg border border-[var(--border)] p-4">
            <summary className="cursor-pointer text-sm">Upload another report</summary>
            <div className="mt-4">
              <UploadForm childId={id} compact />
            </div>
          </details>
        </>
      )}
    </section>
  );

  const planSection = (
    <section>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted)]">
          {planReady ? `Your 2-week plan${planRange ? ` · ${planRange}` : ''}` : 'Plan'}
        </h2>
        {shownPlan && (
          <Link href={`/plans/${shownPlan.id}`} className="shrink-0 text-xs underline">Open full plan</Link>
        )}
      </div>

      {journey.planError && (
        <p className="mt-3 rounded-lg border border-[var(--border)] p-3 text-sm" role="status">{journey.planError}</p>
      )}

      {!shownPlan && !journey.planError && (
        <p className="mt-3 text-sm text-[var(--muted)]">
          {reports.length === 0
            ? 'Once a report is uploaded and read, you can create a plan from it.'
            : journey.reportInProgress
              ? 'Once the report is ready, you can create a plan from it.'
              : allFindingIds.length > 0
                ? 'Your report is ready — create a plan from it below, or ask for one in chat.'
                : 'There’s nothing in the reports so far to build a plan from.'}
        </p>
      )}

      {currentPlan && (
        <p className="mt-1 text-xs text-[var(--muted)]">
          Every activity for the next two weeks. Each day’s share is on the{' '}
          <Link href={`/children/${id}`} className="underline">Today</Link> tab.
        </p>
      )}

      {currentPlan && (
        <ul className="mt-3 space-y-3">
          {currentPlan.activities.map((a) => (
            <li key={a.id} className="rounded-lg border border-[var(--border)] p-4">
              <div className="flex items-baseline justify-between gap-4">
                <h3 className={a.declined ? 'text-sm text-[var(--muted)] line-through' : 'text-sm font-medium'}>{a.title}</h3>
                {a.estimatedMinutes != null && (
                  <span className="shrink-0 text-xs text-[var(--muted)]">~{a.estimatedMinutes} min</span>
                )}
              </div>
              {!a.declined && <p className="mt-1 text-sm text-[var(--muted)]">{a.instructions}</p>}
              {a.declined ? (
                <p className="mt-2 text-xs text-[var(--muted)]">Removed — won’t come back in future plans</p>
              ) : (
                (() => {
                  const days: Array<{ day: string; status: string }> = scheduleByActivity.get(a.id) ?? [];
                  const done = days.filter((d) => d.status === 'done').length;
                  return (
                    <>
                      {days.length > 0 && (
                        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
                          {days.map((d) => (
                            <span
                              key={d.day}
                              className={
                                d.day === todayDate
                                  ? 'font-medium text-[var(--accent)]'
                                  : d.status === 'done'
                                    ? 'text-[var(--muted)] line-through'
                                    : 'text-[var(--muted)]'
                              }
                            >
                              {d.status === 'done' ? '✓ ' : ''}
                              {d.day === todayDate ? 'Today' : shortDate(d.day, true)}
                            </span>
                          ))}
                          <span className="text-[var(--muted)]">· done {done} of {days.length}</span>
                        </div>
                      )}
                      <TodayActivityActions activityId={a.id} childId={id} mode="plan" />
                    </>
                  );
                })()
              )}
            </li>
          ))}
        </ul>
      )}

      {planReady && (
        <p className="mt-4 text-xs text-[var(--muted)]">
          Want to change something — shorter activities, more art, a different day?{' '}
          <Link href={`/children/${id}/chat`} className="underline">Ask in chat</Link> and the plan is updated for you.
        </p>
      )}

      {allFindingIds.length > 0 && !planInFlight && (
        <RequestPlan
          childId={id}
          usableFindings={usableCount}
          rejectedFindings={rejectedCount}
          unreviewedFindings={unreviewedCount}
          hasExistingPlan={plans.length > 0}
        />
      )}
    </section>
  );

  return (
    <main className="max-w-3xl space-y-10">
      <AutoRefresh active={journey.reportInProgress} />
      {journey.hasGoals ? (
        // On goals, the goals' cycles are the plan — the old plan (and its
        // "Create a plan" card) is hidden.
        <>
          {goalsSection}
          {(reports.length > 0 || goalsWithoutPlan.length === 0) && reportsSection}
        </>
      ) : planReady ? (
        <>
          {planSection}
          {reportsSection}
          {goalsSection}
        </>
      ) : (
        // Goals come first (docs/specs/10-goals-first.md); the old plan
        // section only shows for a child who already has an old plan.
        <>
          {goalsSection}
          {reportsSection}
          {shownPlan && planSection}
        </>
      )}
    </main>
  );
}
