import { getChild, getCurrentPlan, getFamilyConstraints } from '../db/plans.js';
import { getScheduleForDay, todayISODate, type TodaySchedule } from '../db/schedule.js';
import { getGoals, getActiveCycles } from '../db/goals.js';
import { getFindingsForChat, getLatestReportForChat } from '../db/findings.js';
import type { ChildContext } from '../prompts/chat-orchestrator.js';
import { groupFindingsByArea, FINDING_AREA_LABEL } from '../../lib/finding-areas.js';

/**
 * Builds the CHILD CONTEXT block every agent is grounded in — active
 * findings and the current plan, both with ids so an agent can target them
 * with tools. Loaded once per turn and threaded to the orchestrator and
 * every agent it calls, not reloaded per agent call. See
 * docs/specs/08-orchestrator-chat.md (supersedes
 * docs/specs/04-grounded-general-routing.md's version of this file).
 */
export async function loadChildContext(childId: string): Promise<ChildContext> {
  const child = await getChild(childId);
  const [findings, plan, constraints, report, today] = await Promise.all([
    getFindingsForChat(childId),
    getCurrentPlan(childId),
    getFamilyConstraints(child.familyId),
    getLatestReportForChat(childId),
    getScheduleForDay(childId),
  ]);

  // Grouped by area so an answer can follow the same structure the parent
  // sees on the report page, rather than one undivided list.
  const activeFindingsSummary = findings.length
    ? groupFindingsByArea(findings)
        .map(({ area, findings: group }) => {
          const lines = group.map(f => `- [${f.id}] (${f.kind === 'strength' ? 'strength' : 'developing'}) ${f.statement}`);
          return [`${area ? FINDING_AREA_LABEL[area] : 'Other'}:`, ...lines].join('\n');
        })
        .join('\n')
    : '(no active findings yet)';

  // A child on goals (docs/specs/09-goals-and-cycles.md) has their goals'
  // cycles as the plan — the old plan is hidden everywhere else, so chat
  // must not describe it either.
  if (today?.source === 'goals') {
    return {
      childName: child.firstName,
      activeFindingsSummary,
      currentPlanSummary: (await buildGoalsPlanSummary(childId)) + todaySummaryFor(today, true),
      standingPreferences: constraints.otherConstraints ?? '(none stated yet)',
      report,
    };
  }

  const currentPlanSummary = plan
    ? plan.activities
        .map(a => {
          const tags = `${a.declined ? ' (declined)' : ''}${a.completed ? ' (done)' : ''}`;
          const meta = [
            a.estimatedMinutes != null ? `~${a.estimatedMinutes} min` : null,
            a.materials.length ? `materials: ${a.materials.join(', ')}` : 'no materials needed',
          ].join('; ');
          const steps = a.steps.map((s, i) => `    ${i + 1}. ${s}`).join('\n');
          return `- [${a.id}] ${a.title}${tags}: ${a.instructions} (${meta})\n${steps}`;
        })
        .join('\n')
    : '(no plan yet)';

  return {
    childName: child.firstName,
    activeFindingsSummary,
    currentPlanSummary: currentPlanSummary + todaySummaryFor(today, plan !== null),
    standingPreferences: constraints.otherConstraints ?? '(none stated yet)',
    report,
  };
}

/**
 * The plan is the full set; "today" is only what the schedule puts on
 * today's date (db/schedule.ts). Spelled out so "what's for today?" is
 * answered from the schedule, not from the whole plan.
 */
function todaySummaryFor(today: TodaySchedule | null, hasPlan: boolean): string {
  const todayDate = todayISODate();
  if (today && today.activities.length > 0) {
    const range = today.endsOn ? `; plan runs ${today.startsOn} to ${today.endsOn}` : '';
    const lines = today.activities.map(a => {
      const tag = a.dayStatus === 'done' ? ' (done today)' : a.dayStatus === 'skipped' ? ' (skipped today)' : '';
      return `- [${a.id}] ${a.title}${tag}`;
    });
    return `\n\nSCHEDULED FOR TODAY (${todayDate}${range}):\n${lines.join('\n')}`;
  }
  if (!hasPlan) return '';
  if (today?.source === 'goals' && today.endsOn == null) {
    return `\n\nSCHEDULED FOR TODAY (${todayDate}): nothing — no plan has been built from the goals yet.`;
  }
  const finished = today?.endsOn != null && today.endsOn < todayDate;
  return `\n\nSCHEDULED FOR TODAY (${todayDate}): nothing — ${finished ? 'the plan has finished' : 'a rest day'}.`;
}

/**
 * Goals and their running cycles, compact: each active goal with its cycle's
 * focus, dates and activities (times a week), then the goals coming up later.
 * Bank activities not in a cycle are left out to keep the prompt short.
 */
async function buildGoalsPlanSummary(childId: string): Promise<string> {
  const [goals, cycles] = await Promise.all([getGoals(childId, { statuses: ['active', 'upcoming'] }), getActiveCycles(childId)]);
  const active = goals.filter(g => g.status === 'active');
  const upcoming = goals.filter(g => g.status === 'upcoming');

  const lines = active.map(g => {
    const cycle = cycles.find(c => c.goalId === g.id);
    const head = `- Goal [${g.id}] ${FINDING_AREA_LABEL[g.area]}: ${g.title} (success looks like: ${g.successSignal})`;
    if (!cycle) return `${head}\n    no plan built for it yet`;
    const acts = cycle.activities.map(ca => {
      const a = g.activities.find(x => x.id === ca.goalActivityId && x.status === 'active');
      return a ? `    - [${a.id}] ${a.title} — ${a.kind === 'local' ? 'an outing, once a week' : `${ca.timesPerWeek}× a week`}, ~${a.estimatedMinutes ?? '?'} min: ${a.instructions}` : null;
    });
    return [`${head}`, `    current cycle ${cycle.startDate} to ${cycle.endDate}, focus: ${cycle.focus}; check at the end: ${cycle.checkpoint}`, ...acts.filter(Boolean)].join('\n');
  });

  return [
    'The plan is built from long-term goals; each goal working on now runs a short cycle of activities.',
    ...(lines.length ? lines : ['(no goals being worked on now)']),
    ...(upcoming.length ? ['Coming up later:', ...upcoming.map(g => `- ${FINDING_AREA_LABEL[g.area]}: ${g.title}`)] : []),
  ].join('\n');
}
