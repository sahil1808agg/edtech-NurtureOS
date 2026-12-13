/**
 * Formats pipeline output into a chat message. Pure formatting — no model
 * call. Findings publish immediately now (no parent/ops review gate), so
 * this describes them as final, not pending — see
 * src/server/queue/jobs/report-analyse.ts.
 */

import { groupFindingsByArea, FINDING_AREA_LABEL, type FindingArea } from '../../lib/finding-areas.js';
import type { GoalHorizon } from '../db/goals.js';

export function buildFindingsSummaryForChat(
  findings: { kind: 'strength' | 'growth'; area: FindingArea; statement: string }[],
  honestyPath: boolean,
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
  '3_months': 'about 3 months',
  '6_months': 'about 6 months',
  '1_year': 'about a year',
  multi_year: 'a few years',
};

/** The message goals.generate posts once a child's goals are saved — see docs/specs/09-goals-and-cycles.md. */
export function buildGoalsSummaryForChat(
  goals: { title: string; area: FindingArea; horizon: GoalHorizon; cycleDays: number; status: string }[],
  uncoveredAreas: FindingArea[] = [],
): string {
  const line = (g: (typeof goals)[number]) =>
    `- **${FINDING_AREA_LABEL[g.area]}:** ${g.title} (${HORIZON_LABEL[g.horizon]}; progress check every ${g.cycleDays} days)`;

  return [
    `I've set up ${goals.length === 1 ? 'a long-term goal' : `${goals.length} long-term goals`} from the report and what you've told me — as many as fit the time in a week:`,
    '',
    ...goals.map(line),
    ...uncoveredNote(uncoveredAreas),
    '',
    "Each goal has a few activities that get harder as things improve. When you're ready, I can build a plan for the next few weeks from these goals.",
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
  return ['', `${names} ${areas.length === 1 ? "doesn't" : "don't"} have a goal yet — one is added when a goal above is achieved, or ask me to swap one in.`];
}

/** The message goals.generate posts after updating existing goals (spec 09, flow 5) — what changed, then where things stand. */
export function buildGoalsUpdateSummaryForChat(update: {
  added: Array<{ title: string; area: FindingArea; horizon: GoalHorizon; cycleDays: number; status: string }>;
  changedTitles: string[];
  retired: Array<{ title: string }>;
  goals: Array<{ title: string; area: FindingArea; horizon: GoalHorizon; cycleDays: number; status: string }>;
  /** True when a goal has no plan yet — the message then offers to build one. */
  planOffered: boolean;
  uncoveredAreas?: FindingArea[];
}): string {
  const line = (g: (typeof update.goals)[number]) =>
    `- **${FINDING_AREA_LABEL[g.area]}:** ${g.title} (${HORIZON_LABEL[g.horizon]}; progress check every ${g.cycleDays} days)`;
  const changes = [
    ...update.added.map(g => `- Added: ${g.title}`),
    ...update.changedTitles.map(t => `- Updated: ${t}`),
    ...update.retired.map(g => `- Dropped: ${g.title}`),
  ];

  return [
    changes.length ? "I've updated the goals:" : 'The goals already cover that, so nothing needed to change.',
    ...changes,
    '',
    '**Long-term goals**',
    ...update.goals.map(line),
    ...uncoveredNote(update.uncoveredAreas ?? []),
    ...(update.planOffered ? ['', "A goal doesn't have a plan yet — I can build one for the next few weeks."] : []),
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
    ...c.activities.map(a => `- ${a.title} — ${a.kind === 'local' ? 'an outing, once a week' : `${a.timesPerWeek}× a week`}`),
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
