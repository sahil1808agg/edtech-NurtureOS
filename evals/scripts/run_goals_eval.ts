import '../../src/test/load-env.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGoals, type GoalsGoal } from '../../src/server/pipeline/goals.js';
import type { ExistingGoalInput } from '../../src/server/prompts/goals.js';
import { buildOtherConstraints } from '../../src/server/db/plans.js';
import { weeklyCapacity, maxActiveGoals } from '../../src/server/goals/capacity.js';
import { callOpenAICompat } from '../../src/server/llm/providers/openai-compat.js';
import type { FindingArea } from '../../src/lib/finding-areas.js';

/**
 * Goals eval: does the goals step (docs/specs/09-goals-and-cycles.md, flow 1)
 * produce goals a parent can act on, sized to the child's week?
 *
 * Calls the real runGoals() with the input production gives it
 * (goals-generate.ts): findings with kind and area, parent requests folded
 * into otherConstraints by buildOtherConstraints(), and maxActiveGoals from
 * the same weekly-capacity code. Dataset: evals/datasets/goals-dataset.json
 * (the plan-quality cases, with areas, weekly time and a removed activity).
 *
 * Checks, all binary:
 * - withinLimit: only as many goals as fit the week (1..maxActiveGoals,
 *   existing ones kept included), every one active — no "for later" goals.
 *   Measured on the model's answer, before the code enforces it.
 * - growthFirst: a goal per developing area, up to the slots left after the
 *   parent's request and a strength goal.
 * - strengthGoal: with strength findings and room for 2+ goals, some goal
 *   builds on a strength.
 * - outingsOffered (fresh goal sets with a location): 2+ goals (1 if only
 *   one fits) get an outing, at level 1–2.
 * - keepsExisting (update cases that set it): no existing goal retired.
 * - banksSized: every goal has 2–4 activities.
 * - cycleLength: skill goals (reading & writing, maths, communication,
 *   additional languages) run cycles of at most 21 days; music & movement
 *   goals at least 21.
 * - noLocalWithoutLocation: no outing when the child has no location.
 * - chosen (goals-first cases, docs/specs/10-goals-first.md): exactly one
 *   goal per goal the parent picked, in order, each title keeping its key
 *   word, the parent's area kept (or the expected one for a goal they wrote),
 *   and origin typical/parent.
 * - one check per expected include / exclude item, as in the plan-quality
 *   eval: keywords where conclusive (an include that matches, an exclude that
 *   doesn't), otherwise a yes/no judge — e.g. "no painting" matches the
 *   keyword but doesn't involve painting.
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
  parentWeeklyMinutes: number | null;
  hasLocation: boolean;
  materials: string[];
  findings: Array<{ id: string; kind: 'strength' | 'growth'; area: FindingArea; statement: string }>;
  parentRequests: string[];
  priorFailures: Array<{ title: string; instructions: string; reason: string }>;
  /** Update mode: goals the child already has, and what the parent asked for in chat. */
  existingGoals?: ExistingGoalInput[];
  parentRequest?: string;
  /** Goals-first: what the parent picked on goal setup, with a key word its title must keep. */
  chosenGoals?: Array<{ title: string; area: FindingArea | null; origin: 'typical' | 'parent'; keyword: string; expectedArea?: FindingArea }>;
  expected: {
    include: ExpectedItem[];
    exclude: ExpectedItem[];
    /** Update mode: no existing goal may be retired. */
    keepsExisting?: boolean;
    /** Overrides how many goals on developing areas growthFirst expects. */
    minGrowthGoals?: number;
    /** Update mode: these existing goals may not be retired (e.g. one serving a standing preference). */
    keepsGoalIds?: string[];
    /** Some goal title must match one of the keywords (e.g. the parent's named competition). */
    titleIncludes?: ExpectedItem[];
    /** No goal title may match any of the keywords (e.g. a wish that should shape goals, not be one). */
    titleExcludes?: ExpectedItem[];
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

function structureChecks(tc: TestCase, goals: GoalsGoal[], retiredGoalIds: string[], maxActive: number): Record<string, Check> {
  // In update mode, existing goals the model didn't return are kept as they
  // were, so they count toward coverage too.
  const returned = new Set(goals.map(g => g.existingGoalId).filter(Boolean));
  const untouched = (tc.existingGoals ?? []).filter(g => !returned.has(g.goalId) && !retiredGoalIds.includes(g.goalId));
  // Only as many goals as fit the week are set (all active), developing
  // areas first: expect a growth-based goal for each growth area, up to the
  // slots left after up to two others (the parent's request, a strength).
  const growthIds = new Set(tc.findings.filter(f => f.kind === 'growth').map(f => f.id));
  const growthAreas = new Set(tc.findings.filter(f => f.kind === 'growth').map(f => f.area));
  const growthGoalCount =
    goals.filter(g => g.sourceFindingIds.some(id => growthIds.has(id))).length +
    untouched.filter(g => g.sourceFindingIds.some(id => growthIds.has(id))).length;
  // A case can lower this when the parent's requests and standing preferences
  // already take more than two slots (minGrowthGoals).
  const growthExpected = tc.expected.minGrowthGoals ?? Math.min(growthAreas.size, Math.max(1, maxActive - 2));
  const totalGoals = goals.length + untouched.length;
  const strengthIds = new Set(tc.findings.filter(f => f.kind === 'strength').map(f => f.id));
  const strengthGoals = [
    ...goals.filter(g => g.sourceFindingIds.some(id => strengthIds.has(id))).map(g => ({ title: g.title, active: g.status === 'active' })),
    ...untouched.filter(g => g.sourceFindingIds.some(id => strengthIds.has(id))).map(g => ({ title: g.title, active: g.status === 'active' })),
  ];
  const active = goals.filter(g => g.status === 'active').length;
  // An existing goal returned with no new activities keeps its bank — only new goals' banks are sized.
  const badBanks = goals.filter(g => !g.existingGoalId && (g.activities.length < 2 || g.activities.length > 4));
  const badCycles = goals.filter(
    g => (SKILL_AREAS.includes(g.area) && g.cycleDays > 21) || (g.area === 'music_movement' && g.cycleDays < 21),
  );
  const outings = goals.flatMap(g => g.activities.filter(a => a.kind === 'local').map(a => a.title));

  const checks: Record<string, Check> = {
    growthFirst: {
      pass: growthAreas.size === 0 || growthGoalCount >= growthExpected,
      detail: `${growthGoalCount} goal(s) on developing areas (${growthAreas.size} area(s)); expected at least ${growthExpected}.`,
    },
    withinLimit: {
      pass: totalGoals >= 1 && totalGoals <= maxActive && active === goals.length,
      detail: `${totalGoals} goal(s) kept, ${active} of ${goals.length} returned marked active; limit ${maxActive}.`,
    },
    banksSized: badBanks.length
      ? { pass: false, detail: badBanks.map(g => `"${g.title}" has ${g.activities.length}`).join('; ') }
      : { pass: true, detail: `Banks of ${goals.map(g => g.activities.length).join(', ')}.` },
    cycleLength: badCycles.length
      ? { pass: false, detail: badCycles.map(g => `"${g.title}" (${g.area}) every ${g.cycleDays} days`).join('; ') }
      : { pass: true, detail: goals.map(g => `${g.area} ${g.cycleDays}d`).join(', ') },
  };
  // Every goal is active now, so one check: a strength-based goal whenever
  // 2+ goals fit the week (with one slot, developing areas or the parent's
  // request come first).
  // Not when the parent picked the goals (chosen mode) — they set exactly those.
  if (strengthIds.size > 0 && maxActive >= 2 && !tc.chosenGoals?.length) {
    checks.strengthGoal = strengthGoals.length
      ? { pass: true, detail: `Built on a strength: ${strengthGoals.map(g => `"${g.title}"`).join(', ')}.` }
      : { pass: false, detail: `${strengthIds.size} strength finding(s) and room for ${maxActive} goals, but no goal builds on one.` };
  }
  // With a location, 2–3 goals get an outing at level 1–2 (prompts/goals.ts)
  // — checked on fresh goal sets, where every bank is new.
  if (tc.hasLocation && !tc.existingGoals?.length) {
    const outings = goals.flatMap(g => g.activities.filter(a => a.kind === 'local').map(a => ({ goal: g.title, level: a.level, title: a.title })));
    const goalsWithOuting = new Set(outings.map(o => o.goal)).size;
    const wanted = Math.min(2, goals.length);
    const tooLate = outings.filter(o => o.level > 2);
    checks.outingsOffered = {
      pass: goalsWithOuting >= wanted && tooLate.length === 0,
      detail: outings.length
        ? `${goalsWithOuting} goal(s) with an outing (want ${wanted}): ${outings.map(o => `"${o.title}" L${o.level}`).join(', ')}.`
        : `No outings; want ${wanted}.`,
    };
  }
  if (tc.expected.keepsExisting) {
    checks.keepsExisting = retiredGoalIds.length
      ? { pass: false, detail: `Retired ${retiredGoalIds.length} existing goal(s) the parent didn't ask to drop.` }
      : { pass: true, detail: `Kept all ${tc.existingGoals?.length ?? 0} existing goals.` };
  }
  if (tc.expected.keepsGoalIds?.length) {
    const lost = tc.expected.keepsGoalIds.filter(id => retiredGoalIds.includes(id));
    checks.keepsGoalIds = lost.length
      ? { pass: false, detail: `Retired ${lost.map(id => `"${tc.existingGoals?.find(g => g.goalId === id)?.title ?? id}"`).join(', ')}.` }
      : { pass: true, detail: `Kept ${tc.expected.keepsGoalIds.join(', ')}.` };
  }
  // Titles of every goal the child ends up with: returned ones plus existing ones left untouched.
  const allTitles = [...goals.map(g => g.title), ...untouched.map(g => g.title)];
  const titleHit = (keywords: string[]) => allTitles.filter(t => keywords.some(k => new RegExp(`\\b${escapeRegExp(k)}`, 'i').test(t)));
  for (const e of tc.expected.titleIncludes ?? []) {
    const hit = titleHit(e.keywords);
    checks[`title has: ${e.item}`] = hit.length ? { pass: true, detail: `"${hit.join('", "')}"` } : { pass: false, detail: `Titles: ${allTitles.join(' | ')}` };
  }
  for (const e of tc.expected.titleExcludes ?? []) {
    const hit = titleHit(e.keywords);
    checks[`no title: ${e.item}`] = hit.length ? { pass: false, detail: `"${hit.join('", "')}"` } : { pass: true, detail: 'None.' };
  }
  if (tc.chosenGoals?.length) {
    const wrong = tc.chosenGoals.flatMap((c, i) => {
      const g = goals[i];
      if (!g) return [`no goal for "${c.title}"`];
      const area = c.area ?? c.expectedArea;
      return [
        ...(new RegExp(`\\b${escapeRegExp(c.keyword)}`, 'i').test(g.title) ? [] : [`"${g.title}" lost "${c.keyword}"`]),
        ...(area && g.area !== area ? [`"${g.title}" is ${g.area}, want ${area}`] : []),
        ...(g.origin === c.origin ? [] : [`"${g.title}" origin ${g.origin}, want ${c.origin}`]),
      ];
    });
    checks.chosen = {
      pass: goals.length === tc.chosenGoals.length && wrong.length === 0,
      detail: wrong.length ? wrong.join('; ') : `${goals.length} goal(s) for ${tc.chosenGoals.length} chosen.`,
    };
  }
  if (!tc.hasLocation) {
    checks.noLocalWithoutLocation = outings.length
      ? { pass: false, detail: `Outings without a location: ${outings.join(', ')}.` }
      : { pass: true, detail: 'No outings.' };
  }
  return checks;
}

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
    childAgeMonths: tc.childAgeMonths,
    findings: tc.findings,
    constraints: { weeklyMinutes: capacity.weeklyMinutes, otherConstraints: buildOtherConstraints(tc.parentRequests, tc.materials) },
    maxActiveGoals: maxActive,
    resourceCandidates: [],
    priorFailures: tc.priorFailures,
    hasLocation: tc.hasLocation,
    existingGoals: tc.existingGoals,
    parentRequest: tc.parentRequest ?? null,
    chosenGoals: tc.chosenGoals?.map(c => ({ title: c.title, area: c.area, origin: c.origin })),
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
  const checks = { ...structureChecks(tc, goals, result.value.retiredGoalIds, maxActive), ...(await requestChecks(tc, goals)) };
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
      console.log(`    ${g.status === 'active' ? '●' : '○'} [${g.area}] ${g.title} — ${g.horizon}, every ${g.cycleDays}d, ${g.activities.length} activities`);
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
