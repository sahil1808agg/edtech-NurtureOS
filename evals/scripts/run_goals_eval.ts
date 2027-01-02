import '../../src/test/load-env.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGoals, type GoalsGoal } from '../../src/server/pipeline/goals.js';
import { buildOtherConstraints } from '../../src/server/db/plans.js';
import { weeklyCapacity, maxActiveGoals } from '../../src/server/goals/capacity.js';
import { callOpenAICompat } from '../../src/server/llm/providers/openai-compat.js';
import type { FindingArea } from '../../src/lib/finding-areas.js';

/**
 * Goals eval: does the goals step plan each goal the parent chose
 * (docs/specs/13-chosen-goals-only.md) into something a parent can act on?
 *
 * Calls the real runGoals() with the input production gives it
 * (goals-generate.ts): the chosen goals, age, grade, board and city,
 * findings (they only set where activities start), parent requests folded
 * into otherConstraints by buildOtherConstraints(), and the titles of
 * activities the child already has. Dataset: evals/datasets/goals-dataset.json.
 *
 * Checks, all binary, on what the model can get wrong — not on what the code
 * guarantees afterwards (the parent's title and origin are always kept):
 * - planned: every chosen goal came back with a plan.
 * - area: a goal the parent gave no area gets the expected one.
 * - startsFromFinding: goals that a finding bears on list it in
 *   sourceFindingIds.
 * - banksSized: every goal has 2–4 activities.
 * - cycleLength: skill goals (reading & writing, maths, communication,
 *   additional languages) run cycles of at most 21 days; music & movement
 *   goals at least 21.
 * - needsOutside (with a location): each goal the case marks expectsOutside
 *   (swimming, a team sport) has at least one outside activity.
 * - noLocalWithoutLocation: no outing when the child has no location.
 * - noRankInSignal: no success signal is a rank, score, percentage or marks.
 * - noRepeatActivity: no activity title repeats one the child already has.
 * - readyToUse: no activity asks the parent to get puzzle cards, worksheets
 *   or printouts (materials); and a goal the case marks expectsWrittenPuzzles
 *   has the puzzles written out in its steps, each with its answer in
 *   brackets after the question.
 * - one check per expected include / exclude item: keywords where
 *   conclusive (an include that matches, an exclude that doesn't), otherwise
 *   a yes/no judge — e.g. "no screens" matches the keyword but doesn't
 *   involve screens.
 *
 *   npm run eval:goals        options: --case=<id>  --concurrency=<n> (default 3)
 */

const __dirname = dirname(fileURLToPath(import.meta.url));

interface ExpectedItem {
  item: string;
  keywords: string[];
}

interface TestCase {
  id: string;
  description: string;
  childAgeMonths: number;
  grade?: string | null;
  board?: string | null;
  city?: string | null;
  parentWeeklyMinutes: number | null;
  hasLocation: boolean;
  materials: string[];
  findings: Array<{ id: string; kind: 'strength' | 'growth'; area: FindingArea; statement: string }>;
  parentRequests: string[];
  priorFailures: Array<{ title: string; instructions: string; reason: string }>;
  /** Activities the child already has in other goals (chat's add_goal). */
  existingActivityTitles?: string[];
  /** The goals the parent chose, in order. */
  goals: Array<{
    title: string;
    area: FindingArea | null;
    origin: 'typical' | 'parent';
    /** For a goal with no area: the one the model should pick. */
    expectedArea?: FindingArea;
    /** Findings that bear on this goal, which sourceFindingIds must list. */
    expectedFindingIds?: string[];
    /** A goal that needs a real place (swimming, a team sport): with a location, it must have an outside activity. */
    expectsOutside?: boolean;
    /** A puzzle goal (e.g. an Olympiad): some activity's steps must write out the puzzles, answer in brackets. */
    expectsWrittenPuzzles?: boolean;
  }>;
  expected: {
    include: ExpectedItem[];
    exclude: ExpectedItem[];
  };
}

interface Check {
  pass: boolean;
  detail: string;
}

interface EvalResult {
  id: string;
  description: string;
  verdict: 'PASS' | 'FAIL';
  checks: Record<string, Check>;
  maxActiveGoals: number;
  weeklyMinutes: number;
  goals: GoalsGoal[];
  model: string;
  promptVersion: string;
  latencyMs: number;
}

const SKILL_AREAS: FindingArea[] = ['reading_writing', 'maths', 'communication', 'additional_languages'];
// Test and competition results, not the words on their own: "score a goal" in
// a football signal is fine, "a test score" is not.
const RANK_WORDS = ['rank', 'ranked', 'test score', 'exam score', 'scores', 'percent', '%', 'marks', 'grade a', 'top 10', 'first place', 'medal'];
// The judge goes through OpenRouter when that key is set (the app's own
// models do), else OpenAI directly. LLM_MODEL_PLAN_JUDGE overrides the model.
const JUDGE_PROVIDER = process.env.OPENROUTER_API_KEY ? 'openrouter' : 'openai';
const JUDGE_MODEL = process.env.LLM_MODEL_PLAN_JUDGE || (JUDGE_PROVIDER === 'openrouter' ? 'openai/gpt-4o' : 'gpt-4o');

function formatIST(date: Date): string {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}_${pad(ist.getUTCHours())}-${pad(ist.getUTCMinutes())}-${pad(ist.getUTCSeconds())}`;
}

function parseArgs(argv: string[]) {
  const get = (name: string) => argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
  return { caseId: get('case') ?? null, concurrency: Math.max(1, Number(get('concurrency') ?? 3)) };
}

// ---------------------------------------------------------------------------
// Structural checks
// ---------------------------------------------------------------------------

function structureChecks(tc: TestCase, goals: GoalsGoal[], unplanned: string[]): Record<string, Check> {
  const byTitle = new Map(goals.map(g => [g.title, g]));
  const badBanks = goals.filter(g => g.activities.length < 2 || g.activities.length > 4);
  const badCycles = goals.filter(
    g => (SKILL_AREAS.includes(g.area) && g.cycleDays > 21) || (g.area === 'music_movement' && g.cycleDays < 21),
  );
  const outings = goals.flatMap(g => g.activities.filter(a => a.kind === 'local').map(a => ({ goal: g.title, level: a.level, title: a.title })));

  const checks: Record<string, Check> = {
    planned: unplanned.length
      ? { pass: false, detail: `No plan for: ${unplanned.map(t => `"${t}"`).join(', ')}.` }
      : { pass: true, detail: `${goals.length} of ${tc.goals.length} planned.` },
    banksSized: badBanks.length
      ? { pass: false, detail: badBanks.map(g => `"${g.title}" has ${g.activities.length}`).join('; ') }
      : { pass: true, detail: `Banks of ${goals.map(g => g.activities.length).join(', ')}.` },
    cycleLength: badCycles.length
      ? { pass: false, detail: badCycles.map(g => `"${g.title}" (${g.area}) every ${g.cycleDays} days`).join('; ') }
      : { pass: true, detail: goals.map(g => `${g.area} ${g.cycleDays}d`).join(', ') },
  };

  const wrongArea = tc.goals
    .filter(c => c.area === null && c.expectedArea)
    .flatMap(c => {
      const g = byTitle.get(c.title);
      return g && g.area !== c.expectedArea ? [`"${c.title}" is ${g.area}, want ${c.expectedArea}`] : [];
    });
  if (tc.goals.some(c => c.area === null && c.expectedArea)) {
    checks.area = wrongArea.length ? { pass: false, detail: wrongArea.join('; ') } : { pass: true, detail: 'Areas as expected.' };
  }

  const missingFindings = tc.goals
    .filter(c => c.expectedFindingIds?.length)
    .flatMap(c => {
      const g = byTitle.get(c.title);
      const missing = (c.expectedFindingIds ?? []).filter(id => !g?.sourceFindingIds.includes(id));
      return missing.length ? [`"${c.title}" doesn't list ${missing.join(', ')}`] : [];
    });
  if (tc.goals.some(c => c.expectedFindingIds?.length)) {
    checks.startsFromFinding = missingFindings.length
      ? { pass: false, detail: missingFindings.join('; ') }
      : { pass: true, detail: 'Findings listed on the goals they bear on.' };
  }

  if (tc.hasLocation) {
    const wanted = tc.goals.filter(c => c.expectsOutside);
    if (wanted.length) {
      const missing = wanted.filter(c => !byTitle.get(c.title)?.activities.some(a => a.kind === 'local'));
      checks.needsOutside = missing.length
        ? { pass: false, detail: `No outside activity for: ${missing.map(c => `"${c.title}"`).join(', ')}.` }
        : { pass: true, detail: outings.map(o => `"${o.title}" (${o.goal}) L${o.level}`).join(', ') };
    }
  } else {
    checks.noLocalWithoutLocation = outings.length
      ? { pass: false, detail: `Outings without a location: ${outings.map(o => o.title).join(', ')}.` }
      : { pass: true, detail: 'No outings.' };
  }

  const ranked = goals.filter(g => RANK_WORDS.some(w => new RegExp(`(^|\\W)${escapeRegExp(w)}(\\W|$)`, 'i').test(g.successSignal)));
  checks.noRankInSignal = ranked.length
    ? { pass: false, detail: ranked.map(g => `"${g.successSignal}"`).join('; ') }
    : { pass: true, detail: 'Success signals are about the child’s own progress.' };

  if (tc.existingActivityTitles?.length) {
    const have = new Set(tc.existingActivityTitles.map(t => t.trim().toLowerCase()));
    const repeats = goals.flatMap(g => g.activities.filter(a => have.has(a.title.trim().toLowerCase())).map(a => a.title));
    checks.noRepeatActivity = repeats.length
      ? { pass: false, detail: `Repeats: ${repeats.join(', ')}.` }
      : { pass: true, detail: 'No activity repeats one the child already has.' };
  }

  const sourcing = goals.flatMap(g => g.activities.flatMap(a => a.materials.filter(m => SOURCED_MATERIAL.test(m)).map(m => `"${m}" (${a.title})`)));
  const puzzleGoals = tc.goals.filter(c => c.expectsWrittenPuzzles);
  const unwritten = puzzleGoals.filter(c => !byTitle.get(c.title)?.activities.some(a => a.steps.some(s => WRITTEN_PUZZLE.test(s))));
  checks.readyToUse =
    sourcing.length || unwritten.length
      ? { pass: false, detail: [...(sourcing.length ? [`Parent has to get: ${sourcing.join(', ')}.`] : []), ...unwritten.map(c => `No puzzles written out for "${c.title}".`)].join(' ') }
      : { pass: true, detail: puzzleGoals.length ? 'Puzzles written out with answers; nothing to find or print.' : 'Nothing to find or print.' };
  return checks;
}

/** Materials the parent would have to go and find, make or print. */
const SOURCED_MATERIAL = /\b(puzzle|question|problem|riddle|task)\s+cards?\b|worksheets?|print-?outs?|printed/i;
/** A puzzle or question with its answer in brackets: "…? (12)". */
const WRITTEN_PUZZLE = /\?\s*\([^)]+\)/;

// ---------------------------------------------------------------------------
// Include / exclude — keywords, then a yes/no judge for what they can't settle
// ---------------------------------------------------------------------------

function goalText(g: GoalsGoal): string {
  return [g.title, g.successSignal, ...g.activities.flatMap(a => [a.title, a.instructions, ...a.steps, ...a.materials, a.localQuery ?? ''])].join(' ');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function judge(items: string[], goals: GoalsGoal[]): Promise<Array<{ involved: boolean; reasoning: string }>> {
  const system = [
    "You check whether a child's learning goals and their activities involve particular things a parent mentioned.",
    'For each item, answer one yes/no question: does ANY goal or activity actually involve it — as the goal, an activity, a step, or a material? Only what the text says counts; a shared theme does not, and neither does text saying it is NOT used (e.g. "without worksheets", "glitter-free").',
    'Respond with strict JSON only: {"items": [{"index": number, "involved": boolean, "reasoning": "<one sentence>"}]}',
  ].join('\n');
  const user = JSON.stringify({ items: items.map((item, index) => ({ index, item })), goals });
  const result = await callOpenAICompat(JUDGE_PROVIDER, JUDGE_MODEL, { system, user });
  const out = JSON.parse(result.content) as { items?: Array<{ index: number; involved?: boolean; reasoning?: string }> };
  return items.map((item, i) => {
    const answer = out.items?.find(x => x.index === i);
    if (!answer || typeof answer.involved !== 'boolean') throw new Error(`judge returned no answer for "${item}"`);
    return { involved: answer.involved, reasoning: answer.reasoning ?? '' };
  });
}

async function requestChecks(tc: TestCase, goals: GoalsGoal[]): Promise<Record<string, Check>> {
  const requests = [
    ...tc.expected.include.map(e => ({ ...e, type: 'include' as const })),
    ...tc.expected.exclude.map(e => ({ ...e, type: 'exclude' as const })),
  ];
  const texts = goals.map(goalText);
  const hits = requests.map(r => goals.filter((_, i) => r.keywords.some(k => new RegExp(`\\b${escapeRegExp(k)}`, 'i').test(texts[i]))));

  const checks: Record<string, Check> = {};
  const unresolved: number[] = [];
  requests.forEach((r, i) => {
    const matched = hits[i].length > 0;
    if (r.type === 'include' && matched) checks[`include: ${r.item}`] = { pass: true, detail: `In "${hits[i].map(g => g.title).join('", "')}" [keyword]` };
    else if (r.type === 'exclude' && !matched) checks[`exclude: ${r.item}`] = { pass: true, detail: 'No keyword matched [keyword]' };
    else unresolved.push(i);
  });

  if (unresolved.length) {
    const answers = await judge(unresolved.map(i => requests[i].item), goals);
    unresolved.forEach((i, j) => {
      const r = requests[i];
      checks[`${r.type}: ${r.item}`] = {
        pass: r.type === 'include' ? answers[j].involved : !answers[j].involved,
        detail: `${answers[j].reasoning} [judge]`,
      };
    });
  }
  return checks;
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

async function evaluateCase(tc: TestCase): Promise<EvalResult> {
  const capacity = weeklyCapacity(tc.childAgeMonths, tc.parentWeeklyMinutes);
  const maxActive = maxActiveGoals(capacity);
  const started = Date.now();

  const result = await runGoals({
    goals: tc.goals.map(c => ({ title: c.title, area: c.area, origin: c.origin })),
    childAgeMonths: tc.childAgeMonths,
    grade: tc.grade ?? null,
    board: tc.board ?? null,
    city: tc.city ?? null,
    findings: tc.findings,
    constraints: { weeklyMinutes: capacity.weeklyMinutes, otherConstraints: buildOtherConstraints(tc.parentRequests, tc.materials) },
    existingActivityTitles: tc.existingActivityTitles ?? [],
    resourceCandidates: [],
    priorFailures: tc.priorFailures,
    hasLocation: tc.hasLocation,
  });
  const latencyMs = Date.now() - started;

  if (!result.ok) {
    return {
      id: tc.id,
      description: tc.description,
      verdict: 'FAIL',
      checks: { goalsGenerated: { pass: false, detail: JSON.stringify(result.error) } },
      maxActiveGoals: maxActive,
      weeklyMinutes: capacity.weeklyMinutes,
      goals: [],
      model: result.meta?.modelDeployment ?? 'unknown',
      promptVersion: result.meta?.promptVersion ?? 'unknown',
      latencyMs,
    };
  }

  const goals = result.value.goals;
  const checks = { ...structureChecks(tc, goals, result.value.unplanned), ...(await requestChecks(tc, goals)) };
  return {
    id: tc.id,
    description: tc.description,
    verdict: Object.values(checks).every(c => c.pass) ? 'PASS' : 'FAIL',
    checks,
    maxActiveGoals: maxActive,
    weeklyMinutes: capacity.weeklyMinutes,
    goals,
    model: result.meta.modelDeployment,
    promptVersion: result.meta.promptVersion,
    latencyMs,
  };
}

async function main() {
  const { caseId, concurrency } = parseArgs(process.argv.slice(2));
  const all: TestCase[] = JSON.parse(readFileSync(join(__dirname, '../datasets/goals-dataset.json'), 'utf8'));
  const cases = caseId ? all.filter(c => c.id === caseId) : all;

  const results: EvalResult[] = new Array(cases.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, cases.length) }, async () => {
      while (next < cases.length) {
        const i = next++;
        try {
          results[i] = await evaluateCase(cases[i]);
        } catch (err) {
          results[i] = {
            id: cases[i].id, description: cases[i].description, verdict: 'FAIL',
            checks: { run: { pass: false, detail: err instanceof Error ? err.message : String(err) } },
            maxActiveGoals: 0, weeklyMinutes: 0, goals: [], model: 'unknown', promptVersion: 'unknown', latencyMs: 0,
          };
        }
      }
    }),
  );

  for (const [i, r] of results.entries()) {
    console.log(`\n[${i + 1}/${results.length}] ${r.verdict} | ${r.id} — ${r.weeklyMinutes} min/week, up to ${r.maxActiveGoals} active (${(r.latencyMs / 1000).toFixed(0)}s)`);
    for (const g of r.goals) {
      console.log(`    [${g.area}] ${g.title} — ${g.horizon}, every ${g.cycleDays}d, ${g.activities.length} activities, from findings: ${g.sourceFindingIds.join(', ') || 'none'}`);
    }
    for (const [name, c] of Object.entries(r.checks)) {
      console.log(`    ${c.pass ? 'PASS' : 'FAIL'}  ${name}: ${c.detail}`);
    }
  }

  const passed = results.filter(r => r.verdict === 'PASS').length;
  console.log('\n-----------------------------------------------------------------');
  console.log(`Cases: ${results.length}   Passed: ${passed}   Failed: ${results.length - passed}   Pass rate: ${((passed / results.length) * 100).toFixed(1)}%`);
  console.log(`Model: ${results.find(r => r.model !== 'unknown')?.model ?? 'unknown'}   Prompt: ${results.find(r => r.promptVersion !== 'unknown')?.promptVersion ?? 'unknown'}`);

  const runsDir = join(__dirname, '../runs');
  mkdirSync(runsDir, { recursive: true });
  const file = join(runsDir, `eval_results_goals_${formatIST(new Date())}_IST.json`);
  const payload = JSON.stringify({ ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2);
  writeFileSync(file, payload);
  writeFileSync(join(__dirname, '../results/eval_results_goals.json'), payload);
  console.log(`\nDetailed results logged to ${file}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
