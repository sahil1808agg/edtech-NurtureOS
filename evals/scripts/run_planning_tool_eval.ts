import '../../src/test/load-env.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlanningAgentSystemPrompt } from '../../src/server/prompts/chat-planning-agent.js';
import type { ChildContext } from '../../src/server/prompts/chat-orchestrator.js';
import { PLANNING_AGENT_TOOL_DEFINITIONS_FOR_MODEL, type ToolName } from '../../src/server/chat/tools.js';
import { callChatModel } from '../../src/server/llm/chat-client.js';

/**
 * Binary pass/fail tool-selection eval for the planning agent, same "dumbest
 * possible eval" approach as run_evals.ts (orchestrator routing) — just one
 * layer deeper: where that eval checks which AGENT gets called, this checks
 * which TOOL the planning agent picks once it's already been handed a turn,
 * and (for drop_goal) whether it targeted the right goal. The ambiguities it
 * covers (templates/chat-planning-agent.md): one activity vs a whole goal,
 * a lasting preference vs a new goal, and goals only ever being what the
 * parent names (docs/specs/13-chosen-goals-only.md). No judge needed: tool
 * choice and args are exact-match checks on the model's first tool-call turn.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));

function formatIST(date: Date): string {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}_${pad(ist.getUTCHours())}-${pad(ist.getUTCMinutes())}-${pad(ist.getUTCSeconds())}`;
}

interface TestCase {
  id: string;
  input: string;
  /** Empty: the agent should answer without calling any tool. */
  expectedTools: ToolName[];
  /** Only checked when the agent calls drop_goal. */
  expectedGoalId?: string;
  /** Other tool sets that also count as correct (e.g. saving a preference alongside add_goal). */
  acceptableToolSets?: ToolName[][];
  /** Adds a third goal with no plan yet, for the cases where build_plan is the right call. */
  goalWithoutPlan?: boolean;
  note: string;
}

interface EvalResult {
  id: string;
  input: string;
  expectedTools: ToolName[];
  actualTools: string[];
  verdict: 'PASS' | 'FAIL';
  reasoning: string;
  model: string;
}

// The child on long-term goals: Current plan is the goals block chat/context.ts
// builds. a3333333... is "Word blending game"; c2222222... is the Arts goal. Ids must be real UUIDs (hex only), or the model "fixes" them to match the tool schema.
const FIXTURE_CONTEXT: ChildContext = {
  childName: 'Maya',
  activeFindingsSummary: [
    '- [f1111111-1111-1111-1111-111111111111] Building confidence sounding out unfamiliar words while reading aloud',
    '- [f2222222-2222-2222-2222-222222222222] Strong number sense; comfortable with addition and subtraction within 20',
    '- [f3333333-3333-3333-3333-333333333333] Handwriting legibility is inconsistent, especially with lowercase letters',
  ].join('\n'),
  currentPlanSummary: [
    'The plan is built from long-term goals — as many as fit the week; each runs a short cycle of activities.',
    '- Goal [c1111111-1111-1111-1111-111111111111] Reading & writing: Sound out unfamiliar words confidently (success looks like: reads a new page aloud, sounding out tricky words without help)',
    '    current cycle 2026-12-13 to 2026-12-26, focus: Blending three-letter words; check at the end: Does Maya blend new three-letter words on her own?',
    '    - [a3333333-3333-3333-3333-333333333333] Word blending game — 3× a week, ~10 min: Blend sounds into words with letter cards.',
    '- Goal [c2222222-2222-2222-2222-222222222222] Arts: Draw and talk about her pictures (success looks like: describes what she drew and why)',
    '    current cycle 2026-12-13 to 2026-12-26, focus: Describing colours and shapes; check at the end: Does Maya describe her drawing unprompted?',
    '    - [a4444444-4444-4444-4444-444444444444] Picture talk — 2× a week, ~10 min: Draw, then describe the picture.',
  ].join('\n'),
  standingPreferences: '(none stated yet)',
  aboutChild: 'Today is Wednesday 30 December 2026. The child is 7 years 2 months old, in Grade 2.',
  channel: 'app',
  report: null,
};

// A third goal with no cycle yet — the build_plan cases add it to Current plan.
const GOAL_WITHOUT_PLAN = [
  '- Goal [c3333333-3333-3333-3333-333333333333] Maths: Count and compare numbers to 100 (success looks like: compares two numbers and says which is bigger)',
  '    no plan built for it yet',
].join('\n');

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((v, i) => v === sortedB[i]);
}

async function evaluateCase(testCase: TestCase): Promise<EvalResult> {
  const context = testCase.goalWithoutPlan ? { ...FIXTURE_CONTEXT, currentPlanSummary: `${FIXTURE_CONTEXT.currentPlanSummary}\n${GOAL_WITHOUT_PLAN}` } : FIXTURE_CONTEXT;
  const system = buildPlanningAgentSystemPrompt(context);
  const turn = await callChatModel('chat_planning_agent', system, [{ role: 'user', content: testCase.input }], PLANNING_AGENT_TOOL_DEFINITIONS_FOR_MODEL);
  const calls = turn.message.toolCalls ?? [];
  const actualTools = calls.map(c => c.name);

  let verdict: 'PASS' | 'FAIL' = 'PASS';
  let reasoning: string;

  if (![testCase.expectedTools, ...(testCase.acceptableToolSets ?? [])].some(set => sameSet(actualTools, set))) {
    verdict = 'FAIL';
    reasoning = `Expected tool(s) [${testCase.expectedTools.join(', ')}] but got [${actualTools.length ? actualTools.join(', ') : '(none)'}].`;
  } else if (testCase.expectedGoalId !== undefined && calls.some(c => c.name === 'drop_goal')) {
    const goalId = (calls.find(c => c.name === 'drop_goal')?.args as { goalId?: string } | undefined)?.goalId;
    if (goalId !== testCase.expectedGoalId) {
      verdict = 'FAIL';
      reasoning = `drop_goal targeted goalId "${goalId}" but expected "${testCase.expectedGoalId}".`;
    } else {
      reasoning = `Correctly called drop_goal on "${goalId}".`;
    }
  } else {
    reasoning = actualTools.length ? `Correctly called [${actualTools.join(', ')}].` : 'Correctly answered without a tool.';
  }

  return {
    id: testCase.id,
    input: testCase.input,
    expectedTools: testCase.expectedTools,
    actualTools,
    verdict,
    reasoning,
    model: turn.model,
  };
}

async function main() {
  const runAt = new Date();
  const datasetPath = join(__dirname, '..', 'datasets', 'planning-tool-selection-dataset.json');
  const dataset: TestCase[] = JSON.parse(readFileSync(datasetPath, 'utf8'));

  console.log('\n' + '='.repeat(65));
  console.log('   RUNNING PLANNING-AGENT TOOL-SELECTION EVAL (live LLM calls)');
  console.log('='.repeat(65) + '\n');

  const results: EvalResult[] = [];

  for (const [idx, testCase] of dataset.entries()) {
    const res = await evaluateCase(testCase);
    results.push(res);

    console.log(`[${idx + 1}/${dataset.length}] ${res.verdict} | ${res.id}`);
    console.log(`    Input:    "${res.input}"`);
    console.log(`    Expected: [${res.expectedTools.join(', ')}]`);
    console.log(`    Actual:   [${res.actualTools.length ? res.actualTools.join(', ') : '(none)'}]`);
    console.log(`    Details:  ${res.reasoning}\n`);
  }

  const total = results.length;
  const passed = results.filter(r => r.verdict === 'PASS').length;
  const failed = total - passed;
  const passRate = total > 0 ? (passed / total) * 100 : 0;

  console.log('-'.repeat(65));
  console.log('EVALUATION SUMMARY');
  console.log('-'.repeat(65));
  console.log(`Total Test Cases: ${total}`);
  console.log(`Passed:           ${passed}`);
  console.log(`Failed:           ${failed}`);
  console.log(`Final Pass Rate:  ${passRate.toFixed(1)}%`);
  console.log('-'.repeat(65) + '\n');

  const output = {
    runAtIST: `${formatIST(runAt).replace('_', ' ')} IST`,
    runAt: runAt.toISOString(),
    summary: { total, passed, failed, passRate },
    results,
  };

  const runsDir = join(__dirname, '..', 'runs');
  mkdirSync(runsDir, { recursive: true });
  const runPath = join(runsDir, `eval_results_planning_tools_${formatIST(runAt)}_IST.json`);
  writeFileSync(runPath, JSON.stringify(output, null, 2), 'utf8');

  const latestPath = join(__dirname, '..', 'results', 'eval_results_planning_tools.json');
  writeFileSync(latestPath, JSON.stringify(output, null, 2), 'utf8');
  console.log(`Detailed results logged to ${runPath}\n(also updated ${latestPath})\n`);

  if (passRate < 100) process.exitCode = 1;
}

main().catch(err => {
  console.error('Eval run failed:', err);
  process.exitCode = 1;
});
