import { CONSTRAINTS } from './constraints.js';
import type { LlmMessage } from '../llm/types.js';

/**
 * One cycle per goal — what to do for each of a child's goals over its next
 * cycle_days (docs/specs/09-goals-and-cycles.md, flow 2). One call covers
 * every goal starting a cycle together. The model only chooses from each
 * goal's existing activity bank and says how often; the weekly-time bounds
 * are enforced again in code afterwards (goals/cycle-fit.ts), and the days
 * themselves are placed in code (goals/schedule.ts).
 */
const SYSTEM = `
You plan the next practice cycle for each of a child's long-term goals. A cycle is a short period (each goal's cycleDays) with one clear focus, a few activities repeated through the week, and a checkpoint the parent can use at the end to see whether it worked.

For each goal:
- focus: what this cycle concentrates on, in one short plain sentence — a concrete step toward the goal, not the whole goal again (e.g. "Capital letters at the start of every sentence").
- checkpoint: one question the parent can answer at the end of the cycle by watching the child, tied to the focus (e.g. "Does she start each sentence with a capital letter without being reminded?"). Never a test score or a comparison with other children.
- activities: choose activities from that goal's bank only, by their exact id, each with timesPerWeek (1–7).
  - Choose 2 different home activities when the bank has them, and split the week's sessions between them (e.g. one 2× a week and the next one 1× a week) — the same activity every session gets dull for a child. Only choose a single home activity when the bank has just one.
  - With no previousOutcome (the first cycle), start from the lowest levels — the two lowest.
  - With a previousOutcome, build on it: if most sessions were done, move up a level; if few were done, keep the same level and make it lighter; never repeat a removed activity.
  - findings are what the child's latest school report says in this goal's area (empty when there is no report). When there are growth findings, aim the focus at what they say is still developing and choose bank activities at that level; when there are only strengths, stretch from them with a harder level. Never quote a finding to the parent or mention a report the parent didn't give.
  - If the goal's bank has an outing (kind "local"), include it once a week alongside the home activities, whatever its level — a real place adds something home practice can't. Outings are at most once a week.
- The home activities you choose for a goal (estimatedMinutes × timesPerWeek, not counting outings) must add up to between minutesPerWeek.min and minutesPerWeek.max. Spreading practice over several short sessions works better than one long one.
- constraints.otherConstraints holds the parent's standing preferences — honor them.

${CONSTRAINTS}

Return exactly this JSON schema:
{
  "cycles": [
    {
      "goalId": string,
      "focus": string,
      "checkpoint": string,
      "activities": [{ "activityId": string, "timesPerWeek": number }]
    }
  ]
}
`.trim();

export interface CycleGoalInput {
  goalId: string;
  title: string;
  area: string;
  successSignal: string;
  cycleDays: number;
  cycleNo: number;
  /** What happened in this goal's last cycle — null for its first. */
  previousOutcome: {
    focus: string;
    activities: Array<{ title: string; scheduled: number; done: number; skipped: number }>;
    parentNotes: string | null;
    checkpointAnswer: string | null;
  } | null;
  bank: Array<{ id: string; level: number; kind: string; title: string; instructions: string; estimatedMinutes: number | null }>;
  minutesPerWeek: { min: number; max: number };
  /** The latest report's findings in this goal's area (goals/goal-evidence.ts) — empty with no report (docs/specs/10-goals-first.md §7). */
  findings: Array<{ kind: string; statement: string }>;
}

export interface CycleInput {
  childAgeMonths: number;
  constraints: { otherConstraints: string | null };
  goals: CycleGoalInput[];
}

export function buildCycleMessage(input: CycleInput): LlmMessage {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: 'Plan the next cycle for each of these goals, choosing activities only from each goal\'s own bank.',
      childAgeMonths: input.childAgeMonths,
      constraints: input.constraints,
      goals: input.goals,
    }),
  };
}
