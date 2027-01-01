/**
 * Formats pipeline output into a chat message. Pure formatting — no model
 * call. Findings publish immediately now (no parent/ops review gate), so
 * this describes them as final, not pending — see
 * src/server/queue/jobs/report-analyse.ts.
 */

import { groupFindingsByArea, FINDING_AREA_LABEL, type FindingArea } from '../../lib/finding-areas.js';
import type { GoalHorizon } from '../db/goals.js';
import { GOAL_EVIDENCE_LABEL, type GoalEvidenceStatus } from '../goals/goal-evidence.js';

export function buildFindingsSummaryForChat(
  findings: { kind: 'strength' | 'growth'; area: FindingArea; statement: string }[],
  honestyPath: boolean,
  /** The child's goals and what the report says about each — given when they already have goals. */
  goalRows?: Array<{ title: string; status: GoalEvidenceStatus }>,
): string {
  if (honestyPath || findings.length === 0) {
    return "I've looked at that report, but there wasn't enough in it to stand behind a finding yet — happy to look again with a clearer copy or a different term's report.";
  }

  // One bold heading per area, matching the grouping on the report page.
  const sections = groupFindingsByArea(findings).flatMap(({ area, findings: group }) => [
    `**${area ? FINDING_AREA_LABEL[area] : 'Other'}**`,
    ...group.map(f => `- ${f.kind === 'strength' ? 'Strength' : 'Developing'}: ${f.statement}`),
    '',
  ]);
  // A child with goals sees how the report lines up with them, and the plan
  // is the next step; without goals, the findings lead to setting some.
  if (goalRows?.length) {
    return [
      `I've been through that report — here's what stood out:`,
      '',
      ...sections,
      "Ask me about any of these here, or open the report to see where each one comes from.",
      buildGoalEvidenceForChat(goalRows),
    ].join('\n');
  }
  return [
    `I've been through that report — here's what stood out:`,
    '',
    ...sections,
    "Ask me about any of these here, or open the report to see where each one comes from. When you're ready, I can turn them into long-term goals for the months ahead.",
  ].join('\n');
}

/**
 * A report stopped by the special-needs check (pipeline/extract.ts,
 * SEN_DETECTED): the app deliberately draws no findings from a report that
 * mentions a diagnosis, specialist referral or support plan. Not a failure
 * to retry — uploading the same report again gives the same answer, so this
 * never says "try again".
 */
export function buildSenDeclineMessageForChat(): string {
  return "This report mentions support needs — such as a specialist assessment or a learning-support plan — that we're not able to interpret, so we haven't drawn findings from it. If you think that's a mistake, let us know.";
}

export function buildFailureMessageForChat(status: 'held' | 'failed'): string {
  return status === 'held'
    ? "I didn't find enough in this report to stand behind a finding — happy to look again if you upload a clearer copy or a different term's report."
    : 'Something went wrong processing that report. Mind trying the upload again?';
}

export function buildPlanSummaryForChat(
  activities: {
    title: string;
    instructions: string;
    steps: string[];
    materials: string[];
    estimatedMinutes: number;
    kind: string;
    resourceId: string | null;
  }[],
  resourceTitleById: Map<string, string> = new Map(),
): string {
  if (activities.length === 0) return "I put together a plan, but it came out empty — let me know if you'd like me to try again.";

  const home = activities.filter(a => a.kind !== 'local');
  const outside = activities.filter(a => a.kind === 'local');
  const describe = (a: (typeof activities)[number]) => {
    const resourceTitle = a.resourceId ? resourceTitleById.get(a.resourceId) : null;
    const label = resourceTitle ? `${a.title} — ${resourceTitle}` : a.title;
    const meta = `~${a.estimatedMinutes} min; ${a.materials.length ? `materials: ${a.materials.join(', ')}` : 'no materials needed'}`;
    // A step can span lines (resolve-local-activities.ts adds a "Try one of
    // these nearby:" step with one place per line) — indent those under the
    // step's number, or markdown lifts them out into top-level bullets.
    const steps = a.steps.map((s, i) => `  ${i + 1}. ${s.replace(/\n/g, '\n     ')}`).join('\n');
    return `- ${label}: ${a.instructions} (${meta})\n${steps}`;
  };
  const section = (label: string, list: typeof activities) =>
    list.length ? [`${label}:`, ...list.map(describe)] : [];

  return ["Here's an updated plan:", ...section('At home', home), ...section('Outside', outside)].join('\n');
}

const HORIZON_LABEL: Record<GoalHorizon, string> = {
  '6_months': 'about 6 months',
  '1_year': 'about a year',
  multi_year: 'a few years',
};

/** The message goals.generate posts once a child's goals are saved — see docs/specs/09-goals-and-cycles.md. */
export function buildGoalsSummaryForChat(
  goals: { title: string; area: FindingArea; horizon: GoalHorizon; cycleDays: number; status: string }[],
  uncoveredAreas: FindingArea[] = [],
  opts: { firstName?: string; hasReport?: boolean; notSet?: NotSet } = {},
): string {
  const line = (g: (typeof goals)[number]) =>
    `- **${FINDING_AREA_LABEL[g.area]}:** ${g.title} (${HORIZON_LABEL[g.horizon]}; progress check every ${g.cycleDays} days)`;

  return [
    `Done — the goals are set: ${goals.length === 1 ? 'one long-term goal' : `${goals.length} long-term goals`}.`,
    '',
    ...goals.map(line),
    ...notSetNote(opts.notSet),
    ...uncoveredNote(uncoveredAreas),
    '',
    opts.hasReport === false
      ? `Each goal has a few activities that get harder as things improve. ${reportNudge(opts.firstName)}`
      : "Each goal has a few activities that get harder as things improve. Tap **Build a plan** below and I'll plan the next few weeks from them, right here.",
  ].join('\n');
}

/**
 * Developing areas left without a goal because only as many goals as fit the
 * week are set (docs/specs/09-goals-and-cycles.md) — said plainly so the
 * parent knows they're not forgotten.
 */
function uncoveredNote(areas: FindingArea[]): string[] {
  if (areas.length === 0) return [];
  const names = areas.map(a => FINDING_AREA_LABEL[a]).join(', ');
  return ['', `The report also mentions ${names}, which ${areas.length === 1 ? "doesn't" : "don't"} have a goal — ask me if you'd like to add one.`];
}

/** Chosen goals that weren't saved (docs/specs/13-chosen-goals-only.md). */
export interface NotSet {
  /** Didn't fit the time the child has in a week alongside the other goals. */
  overLimit: string[];
  /** The goals step returned no plan for them. */
  unplanned: string[];
}

function notSetNote(notSet?: NotSet): string[] {
  if (!notSet) return [];
  const q = (ts: string[]) => ts.map(t => `“${t}”`).join(', ');
  return [
    ...(notSet.overLimit.length
      ? ['', `${q(notSet.overLimit)} didn't fit the time there is in a week alongside these, so ${notSet.overLimit.length === 1 ? "it isn't" : "they aren't"} set. Drop a goal and ask me to add ${notSet.overLimit.length === 1 ? 'it' : 'them'} again.`]
      : []),
    ...(notSet.unplanned.length
      ? ['', `I couldn't set up ${q(notSet.unplanned)} just now — ask me to add ${notSet.unplanned.length === 1 ? 'it' : 'them'} again in a little while.`]
      : []),
  ];
}

/**
 * Goals set but no school report yet (docs/specs/10-goals-first.md): a plan
 * pitched at the child's current level needs the report, so it's asked for
 * first. ChatThread shows "Upload school report" and, for parents without
 * one, "Build a plan without a report".
 */
export function reportNudge(firstName?: string): string {
  const name = firstName ? `${firstName}’s` : 'your child’s';
  return `**Next: upload ${name} latest school report** so the plan starts at the right level — I’ll show what they’re good at and where they need more work for each goal, then build the plan from that. No report to hand? You can build a plan without one.`;
}

/** The chat buttons that follow a goals message: report first when there isn't one, else straight to the plan. */
export function goalsNextActions(needsPlan: boolean, hasReport: boolean): string[] {
  if (!needsPlan) return [];
  return hasReport ? ['build_plan'] : ['upload_report', 'build_plan_anyway'];
}

/**
 * Per goal, what a just-analysed report says about it — the same area
 * matching as the Report & plan tab (goals/goal-evidence.ts) — added to the
 * findings message for a child who already has goals.
 */
export function buildGoalEvidenceForChat(rows: Array<{ title: string; status: GoalEvidenceStatus }>): string {
  if (rows.length === 0) return '';
  return ['', '**Against the goals**', ...rows.map(r => `- ${r.title} — ${GOAL_EVIDENCE_LABEL[r.status]}`)].join('\n');
}

/** The message goals.generate posts after adding goals to a child who already has some (chat's add_goal). */
export function buildGoalsUpdateSummaryForChat(update: {
  added: Array<{ title: string }>;
  goals: Array<{ title: string; area: FindingArea; horizon: GoalHorizon; cycleDays: number; status: string }>;
  notSet?: NotSet;
  /** True when a goal has no plan yet — the message then offers to build one. */
  planOffered: boolean;
  /** False when there's no school report yet — the message then asks for one first. */
  hasReport?: boolean;
  firstName?: string;
}): string {
  const line = (g: (typeof update.goals)[number]) =>
    `- **${FINDING_AREA_LABEL[g.area]}:** ${g.title} (${HORIZON_LABEL[g.horizon]}; progress check every ${g.cycleDays} days)`;

  return [
    update.added.length ? 'Done — added:' : 'Nothing was added.',
    ...update.added.map(g => `- ${g.title}`),
    ...notSetNote(update.notSet),
    '',
    '**Long-term goals**',
    ...update.goals.map(line),
    ...(update.planOffered
      ? [
          '',
          update.hasReport === false
            ? `A goal doesn't have a plan yet. ${reportNudge(update.firstName)}`
            : "A goal doesn't have a plan yet — tap **Build a plan** below and I'll plan the next few weeks, right here.",
        ]
      : []),
  ].join('\n');
}

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The message cycles.start posts once a child's plan (a cycle per active goal) is ready — docs/specs/09-goals-and-cycles.md, flow 2. */
export function buildCyclesSummaryForChat(
  cycles: Array<{
    goalTitle: string;
    area: FindingArea;
    startDate: string;
    endDate: string;
    focus: string;
    checkpoint: string;
    activities: Array<{ title: string; timesPerWeek: number; kind: string }>;
  }>,
): string {
  const sections = cycles.flatMap(c => [
    `**${FINDING_AREA_LABEL[c.area]} — ${c.goalTitle}** (${shortDate(c.startDate)} – ${shortDate(c.endDate)})`,
    `Focus: ${c.focus}`,
    ...c.activities.map(a => `- ${a.title} — ${a.kind === 'local' ? 'outside, ' : ''}${a.timesPerWeek}× a week`),
    `At the end: ${c.checkpoint}`,
    '',
  ]);
  return [
    "Here's the plan for the goals you're working on now:",
    '',
    ...sections,
    "Each day's share is on the Today tab. When a goal's cycle ends, I'll check in on how it went before planning the next one.",
  ].join('\n');
}

/**
 * A cycle's last-day checkpoint question (jobs/cycles-end.ts, spec 09 flow 4):
 * the parent answers Yes / Partly / Not yet, and the next cycle — started
 * tomorrow — builds on it.
 */
export function buildCheckpointQuestionForChat(q: { area: FindingArea; goalTitle: string; focus: string; checkpoint: string }): string {
  return [
    `**Last day of this ${FINDING_AREA_LABEL[q.area]} cycle** (${q.goalTitle})`,
    `This cycle's focus: ${q.focus}`,
    '',
    q.checkpoint,
    '',
    'Tap an answer if you can — tomorrow’s next cycle will build on it.',
  ].join('\n');
}

/** What each finished cycle came to — the opening of the message that brings its next cycle (jobs/cycles-end.ts). */
export function buildCyclesFinishedForChat(
  firstName: string,
  finished: Array<{ area: FindingArea; goalTitle: string; done: number; scheduled: number }>,
): string {
  const line = (f: (typeof finished)[number]) =>
    `- **${FINDING_AREA_LABEL[f.area]}:** ${f.goalTitle} — ${f.scheduled ? `${f.done} of ${f.scheduled} sessions done` : 'no sessions were scheduled'}`;
  return [
    `${firstName}’s ${finished.length === 1 ? 'cycle has' : 'cycles have'} finished:`,
    ...finished.map(line),
  ].join('\n');
}
