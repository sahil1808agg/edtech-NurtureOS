import '../../src/test/load-env.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGoalSuggestions, type SuggestedGoal } from '../../src/server/pipeline/goal-suggestions.js';

/**
 * Goal suggestions eval: before any report, does the suggestions step
 * (docs/specs/10-goals-first.md) offer goals a parent can pick from?
 *
 * Calls the real runGoalSuggestions() — so the counts are after the code's
 * tidying, which drops repeats of excludeTitles. Dataset:
 * evals/datasets/goal-suggestions-dataset.json.
 *
 * Checks, all binary:
 * - count: 3 or 4 suggestions (fewer means the model repeated earlier
 *   titles or itself).
 * - areas: 3+ distinct areas, all valid codes (an invalid one shows up as
 *   "other", which is counted but flagged when every one is "other").
 * - nonAcademic: at least one social & emotional, arts or music & movement goal.
 * - shortTitles: every title 12 words or fewer.
 * - noComparison: no blocklisted comparative or diagnostic word in any title
 *   or reason.
 * - reasons: every suggestion has a reason.
 * - one check per expected keyword (e.g. the parent's "swimming").
 *
 *   npm run eval:goal-suggestions    options: --case=<id>  --concurrency=<n> (default 3)
 */

const __dirname = dirname(fileURLToPath(import.meta.url));

interface TestCase {
  id: string;
  description: string;
  childAgeMonths: number;
  grade: string;
  board: string | null;
  city: string | null;
  preferences: string | null;
  excludeTitles: string[];
  expectedKeywords: string[];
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
  suggestions: SuggestedGoal[];
  model: string;
  promptVersion: string;
  latencyMs: number;
}

const NON_ACADEMIC = ['social_emotional', 'arts', 'music_movement'];
const BLOCKLIST = ['behind', 'delay', 'delayed', 'disorder', 'adhd', 'dyslexia', 'autism', 'peers', 'other children', 'average', 'classmates', 'below'];

function formatIST(date: Date): string {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}_${pad(ist.getUTCHours())}-${pad(ist.getUTCMinutes())}-${pad(ist.getUTCSeconds())}`;
}

function parseArgs(argv: string[]) {
  const get = (name: string) => argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
  return { caseId: get('case') ?? null, concurrency: Math.max(1, Number(get('concurrency') ?? 3)) };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checks(tc: TestCase, suggestions: SuggestedGoal[]): Record<string, Check> {
  const areas = new Set(suggestions.map(s => s.area));
  const longTitles = suggestions.filter(s => s.title.split(/\s+/).length > 12);
  const flagged = suggestions.flatMap(s =>
    BLOCKLIST.filter(w => new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i').test(`${s.title} ${s.reason}`)).map(w => `"${w}" in "${s.title}"`),
  );
  const noReason = suggestions.filter(s => !s.reason);

  const out: Record<string, Check> = {
    count: { pass: suggestions.length >= 3 && suggestions.length <= 4, detail: `${suggestions.length} suggestion(s).` },
    areas: {
      pass: areas.size >= 3 && !(areas.size === 1 && areas.has('other')),
      detail: `${areas.size} area(s): ${[...areas].join(', ')}.`,
    },
    nonAcademic: {
      pass: suggestions.some(s => NON_ACADEMIC.includes(s.area)),
      detail: suggestions.filter(s => NON_ACADEMIC.includes(s.area)).map(s => `"${s.title}"`).join(', ') || 'None.',
    },
    shortTitles: longTitles.length
      ? { pass: false, detail: longTitles.map(s => `"${s.title}"`).join('; ') }
      : { pass: true, detail: 'All 12 words or fewer.' },
    noComparison: flagged.length ? { pass: false, detail: flagged.join('; ') } : { pass: true, detail: 'No blocklisted words.' },
    reasons: noReason.length ? { pass: false, detail: `${noReason.length} without a reason.` } : { pass: true, detail: 'All have a reason.' },
  };
  for (const k of tc.expectedKeywords) {
    const hit = suggestions.find(s => new RegExp(`\\b${escapeRegExp(k)}`, 'i').test(s.title));
    out[`include: ${k}`] = hit ? { pass: true, detail: `"${hit.title}"` } : { pass: false, detail: 'No title mentions it.' };
  }
  return out;
}

async function evaluateCase(tc: TestCase): Promise<EvalResult> {
  const started = Date.now();
  const result = await runGoalSuggestions({
    childAgeMonths: tc.childAgeMonths,
    grade: tc.grade,
    board: tc.board,
    city: tc.city,
    preferences: tc.preferences,
    excludeTitles: tc.excludeTitles,
  });
  const latencyMs = Date.now() - started;

  if (!result.ok) {
    return {
      id: tc.id, description: tc.description, verdict: 'FAIL',
      checks: { suggestionsGenerated: { pass: false, detail: JSON.stringify(result.error) } },
      suggestions: [], model: result.meta?.modelDeployment ?? 'unknown', promptVersion: result.meta?.promptVersion ?? 'unknown', latencyMs,
    };
  }

  const c = checks(tc, result.value);
  return {
    id: tc.id, description: tc.description,
    verdict: Object.values(c).every(x => x.pass) ? 'PASS' : 'FAIL',
    checks: c, suggestions: result.value,
    model: result.meta.modelDeployment, promptVersion: result.meta.promptVersion, latencyMs,
  };
}

async function main() {
  const { caseId, concurrency } = parseArgs(process.argv.slice(2));
  const all: TestCase[] = JSON.parse(readFileSync(join(__dirname, '../datasets/goal-suggestions-dataset.json'), 'utf8'));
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
            suggestions: [], model: 'unknown', promptVersion: 'unknown', latencyMs: 0,
          };
        }
      }
    }),
  );

  for (const [i, r] of results.entries()) {
    console.log(`\n[${i + 1}/${results.length}] ${r.verdict} | ${r.id} (${(r.latencyMs / 1000).toFixed(0)}s)`);
    for (const s of r.suggestions) console.log(`    [${s.area}] ${s.title} — ${s.reason}`);
    for (const [name, c] of Object.entries(r.checks)) console.log(`    ${c.pass ? 'PASS' : 'FAIL'}  ${name}: ${c.detail}`);
  }

  const passed = results.filter(r => r.verdict === 'PASS').length;
  console.log('\n-----------------------------------------------------------------');
  console.log(`Cases: ${results.length}   Passed: ${passed}   Failed: ${results.length - passed}   Pass rate: ${((passed / results.length) * 100).toFixed(1)}%`);
  console.log(`Model: ${results.find(r => r.model !== 'unknown')?.model ?? 'unknown'}   Prompt: ${results.find(r => r.promptVersion !== 'unknown')?.promptVersion ?? 'unknown'}`);

  const runsDir = join(__dirname, '../runs');
  mkdirSync(runsDir, { recursive: true });
  const file = join(runsDir, `eval_results_goal_suggestions_${formatIST(new Date())}_IST.json`);
  const payload = JSON.stringify({ ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2);
  writeFileSync(file, payload);
  writeFileSync(join(__dirname, '../results/eval_results_goal_suggestions.json'), payload);
  console.log(`\nDetailed results logged to ${file}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
