import { serviceClient } from '../../lib/db/clients.js';
import { getChild, getCurrentPlan, getFamilyConstraints, ageMonthsFromDob } from '../db/plans.js';
import { getScheduleForDay, todayISODate, type TodaySchedule } from '../db/schedule.js';
import { getGoals, getActiveCycles, type Goal, type GoalCycle } from '../db/goals.js';
import { getFindingsForChat, getLatestReportForChat, getChatFindingsDate } from '../db/findings.js';
import { getChildProfile } from '../db/children.js';
import { addDays } from '../db/dates.js';
import type { MessageChannel } from '../db/messages.js';
import type { ChildContext } from '../prompts/chat-orchestrator.js';
import { groupFindingsByArea, FINDING_AREA_LABEL } from '../../lib/finding-areas.js';
import { BOARD_LABEL, isBoard } from '../../lib/boards.js';

/**
 * Builds the CHILD CONTEXT block every agent is grounded in — active
 * findings and the current plan, both with ids so an agent can target them
 * with tools. Loaded once per turn and threaded to the orchestrator and
 * every agent it calls, not reloaded per agent call. See
 * docs/specs/08-orchestrator-chat.md (supersedes
 * docs/specs/04-grounded-general-routing.md's version of this file).
 */
export async function loadChildContext(childId: string, opts: { channel: MessageChannel }): Promise<ChildContext> {
  const child = await getChild(childId);
  const [findings, plan, constraints, report, today, profile, findingsDate] = await Promise.all([
    getFindingsForChat(childId),
    getCurrentPlan(childId),
    getFamilyConstraints(child.familyId),
    getLatestReportForChat(childId),
    getScheduleForDay(childId),
    getChildProfile(childId),
    getChatFindingsDate(childId),
  ]);
  const base = {
    childName: child.firstName,
    aboutChild: aboutChild(child.firstName, profile.dob, profile.grade, profile.board),
    channel: opts.channel,
    standingPreferences: constraints.otherConstraints ?? '(none stated yet)',
    report,
  };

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
  const findingsWithDate =
    findings.length && findingsDate ? `From the report analysed on ${longDate(findingsDate.slice(0, 10))}:\n${activeFindingsSummary}` : activeFindingsSummary;

  // A child on goals (docs/specs/09-goals-and-cycles.md) has their goals'
  // cycles as the plan — the old plan is hidden everywhere else, so chat
  // must not describe it either.
  if (today?.source === 'goals') {
    return {
      ...base,
      activeFindingsSummary: findingsWithDate,
      currentPlanSummary: (await buildGoalsPlanSummary(childId)) + todaySummaryFor(today, true),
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
    ...base,
    activeFindingsSummary: findingsWithDate,
    currentPlanSummary: currentPlanSummary + todaySummaryFor(today, plan !== null),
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
 * focus, dates and activities (times a week). Only as many goals as fit
 * the week exist, all active (docs/specs/09-goals-and-cycles.md).
 * Bank activities not in a cycle are left out to keep the prompt short.
 */
async function buildGoalsPlanSummary(childId: string): Promise<string> {
  const [active, cycles] = await Promise.all([getGoals(childId, { statuses: ['active'] }), getActiveCycles(childId)]);
  const days = await cycleDays(cycles);
  const todayDate = todayISODate();

  const lines = active.map(g => {
    const cycle = cycles.find(c => c.goalId === g.id);
    const head = `- Goal [${g.id}] ${FINDING_AREA_LABEL[g.area]}: ${g.title} (success looks like: ${g.successSignal})`;
    if (!cycle) return `${head}\n    no plan built for it yet`;
    const acts = cycle.activities.map(ca => {
      const a = g.activities.find(x => x.id === ca.goalActivityId && x.status === 'active');
      return a ? `    - [${a.id}] ${a.title} — ${a.kind === 'local' ? 'an outing, once a week' : `${ca.timesPerWeek}× a week`}, ~${a.estimatedMinutes ?? '?'} min: ${a.instructions}` : null;
    });
    return [
      head,
      `    current cycle ${cycle.startDate} to ${cycle.endDate}, focus: ${cycle.focus}; check at the end: ${cycle.checkpoint}`,
      `    ${progressLine(days.filter(d => d.cycleId === cycle.id), todayDate)}`,
      ...acts.filter(Boolean),
    ].join('\n');
  });

  return [
    'The plan is built from long-term goals — as many as fit the week; each runs a short cycle of activities.',
    ...(lines.length ? lines : ['(no goals yet)']),
    ...(days.length ? ['', weekSummary(days, active, todayDate)] : []),
  ].join('\n');
}

export interface CycleDay {
  cycleId: string;
  goalActivityId: string;
  day: string;
  status: 'todo' | 'done' | 'skipped';
}

/** Every scheduled day of the running cycles (plan_activity_days, migration 0022). */
async function cycleDays(cycles: GoalCycle[]): Promise<CycleDay[]> {
  if (!cycles.length) return [];
  const { data, error } = await serviceClient()
    .from('plan_activity_days')
    .select('cycle_id, goal_activity_id, day, status')
    .in('cycle_id', cycles.map(c => c.id));
  if (error) throw new Error(`reading cycle days: ${error.message}`);
  return (data ?? []).map(r => ({
    cycleId: r.cycle_id as string,
    goalActivityId: r.goal_activity_id as string,
    day: r.day as string,
    status: r.status as CycleDay['status'],
  }));
}

/** A goal's cycle so far, so "how is she doing on her goals?" is answered from what was actually done. */
export function progressLine(days: CycleDay[], todayDate: string): string {
  const due = days.filter(d => d.day <= todayDate);
  const done = due.filter(d => d.status === 'done').length;
  const skipped = due.filter(d => d.status === 'skipped').length;
  const open = due.length - done - skipped;
  return `progress so far this cycle: ${done} of ${due.length} sessions due by today done, ${skipped} skipped, ${open} not marked (${days.length} sessions in the whole cycle)`;
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`;
}

/** Monday to Sunday of this week, day by day — so "what's on Thursday?" is answered from the real schedule. */
export function weekSummary(days: CycleDay[], goals: Goal[], todayDate: string): string {
  const weekday = new Date(`${todayDate}T00:00:00Z`).getUTCDay();
  const monday = addDays(todayDate, weekday === 0 ? -6 : 1 - weekday);
  const titles = new Map<string, string>();
  for (const g of goals) for (const a of g.activities) titles.set(a.id, a.title);

  const lines = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i);
    const items = days
      .filter(d => d.day === day && titles.has(d.goalActivityId))
      .map(d => `${titles.get(d.goalActivityId)}${d.status === 'todo' ? '' : ` (${d.status})`}`);
    return `- ${dayLabel(day)}${day === todayDate ? ' (today)' : ''}: ${items.length ? items.join('; ') : 'nothing scheduled'}`;
  });
  return [`THIS WEEK (${dayLabel(monday)} to ${dayLabel(addDays(monday, 6))}):`, ...lines].join('\n');
}

function longDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Today's date and who the child is — what an answer often depends on (age, grade, board). */
export function aboutChild(firstName: string, dob: string, grade: string, board: string | null, todayDate = todayISODate()): string {
  const months = ageMonthsFromDob(dob);
  const age = `${Math.floor(months / 12)} years ${months % 12} months old`;
  const school = [grade ? `in ${grade}` : null, board && isBoard(board) ? `on the ${BOARD_LABEL[board]} board` : null].filter(Boolean).join(', ');
  return `Today is ${longDate(todayDate)}. ${firstName} is ${age}${school ? `, ${school}` : ''}.`;
}
