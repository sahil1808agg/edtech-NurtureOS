/**
 * Pinned prompt versions. Incrementing any value is a pull request that
 * triggers the evaluation run in CI — treat these like infrastructure changes.
 */
export const PROMPT_VERSIONS = {
  extract:     process.env.PROMPT_VERSION_EXTRACT     ?? '3',
  normalise:   process.env.PROMPT_VERSION_NORMALISE   ?? '1',
  analyse:     process.env.PROMPT_VERSION_ANALYSE     ?? '3',
  corroborate: process.env.PROMPT_VERSION_CORROBORATE ?? '1',
  plan:        process.env.PROMPT_VERSION_PLAN        ?? '7',
  // Long-term goals with activity banks — replaces plan for children on
  // goals (docs/specs/09-goals-and-cycles.md).
  goals:       process.env.PROMPT_VERSION_GOALS       ?? '11',
  // Goals typical for the child's age, grade and board, offered before any
  // report (docs/specs/10-goals-first.md).
  goal_suggestions: process.env.PROMPT_VERSION_GOAL_SUGGESTIONS ?? '2',
  // One short-term cycle per goal (same spec, flow 2).
  cycle:       process.env.PROMPT_VERSION_CYCLE       ?? '5',
  schedule:    process.env.PROMPT_VERSION_SCHEDULE    ?? '1',
  checkin:     process.env.PROMPT_VERSION_CHECKIN     ?? '2',
  // chatroute/chat are retired — replaced by the orchestrator + 3 agents
  // below. See docs/specs/08-orchestrator-chat.md.
  chat_orchestrator:   process.env.PROMPT_VERSION_CHAT_ORCHESTRATOR   ?? '11',
  chat_report_agent:   process.env.PROMPT_VERSION_CHAT_REPORT_AGENT   ?? '2',
  chat_planning_agent: process.env.PROMPT_VERSION_CHAT_PLANNING_AGENT ?? '13',
  chat_profile_agent:  process.env.PROMPT_VERSION_CHAT_PROFILE_AGENT  ?? '5',
  chat_generic_agent:  process.env.PROMPT_VERSION_CHAT_GENERIC_AGENT  ?? '4',
} as const;

export type PromptKey = keyof typeof PROMPT_VERSIONS;

export function versionTag(key: PromptKey): string {
  return `${key}:${PROMPT_VERSIONS[key]}`;
}
