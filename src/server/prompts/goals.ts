import { CONSTRAINTS } from './constraints.js';
import type { LlmMessage } from '../llm/types.js';
import type { Resource } from './plan.js';

/**
 * Long-term goals for a child, each with a bank of activities — the first
 * layer of docs/specs/09-goals-and-cycles.md. Replaces plan.ts for children
 * on goals. Unlike plan.ts, nothing here is capped at a week's time: the
 * weekly budget applies to cycles (what to do over the next 2–4 weeks),
 * which are built from these banks separately. How many goals may run at
 * once is computed in code (goals/capacity.ts) and passed in.
 */
const SYSTEM = `
You set long-term learning goals for a child, based on their school report findings and what their parent has asked for. Each goal comes with a small bank of activities a parent can do with the child to work toward it. A separate step later decides which activities to do in each 2–4 week cycle — you are not scheduling anything.

Goals:
- A goal is an outcome the child is working toward, in plain words a parent would use, under 12 words (e.g. "Write complete sentences with capitals and full stops", "Swim 10 metres confidently"). Not an activity, not a school code.
- Each goal belongs to exactly one area, using EXACTLY one of these codes: "reading_writing", "maths", "communication", "social_emotional", "arts", "music_movement", "additional_languages", "other".
- Cover every "growth" finding: each one must be listed in some goal's sourceFindingIds. Related findings in the same area can share one goal.
- A "strength" can become a stretch goal that builds on it, but only where it adds something; growth areas come first.
- A parent preference can shape a goal's activities, or become its own goal when it is something to get better at (e.g. "swimming" → "Swim 10 metres confidently", with sourcePreference set and sourceFindingIds empty). A preference that is only a dislike or constraint ("no screens", "no glitter") is never a goal — just never violate it.
- horizon is how long the goal realistically takes for this child's age: "3_months", "6_months", "1_year" or "multi_year".
- cycleDays is how long one practice cycle should run before checking progress, 7–30: about 14 for skill practice (reading & writing, maths, communication, additional languages), about 30 for sport, music and movement, 14–21 for the rest.
- successSignal is what the parent will see when it is working, concrete enough to check at home at the end of a cycle (e.g. "writes 3 sentences in a row with capitals and full stops, unprompted"). Never a test score or a comparison with other children.

Which goals run now:
- At most maxActiveGoals goals have status "active"; every other goal is "upcoming" and starts later. List goals in priority order — active ones first, the most important growth areas and the parent's own requests ahead of stretch goals.
- Do not invent goals just to fill slots. Fewer, well-chosen goals are better than many thin ones.

Activity bank (2–4 activities per goal):
- Activities progress: "level" 1 is where the child is now, higher levels are harder steps toward the goal. Start at 1 and do not skip levels.
- Every activity must work directly on its own goal's area and outcome. Never reuse an activity, or one with the same title or core task, in two goals — each goal gets its own.
- Each activity: "instructions" is one or two sentences (what and why); "steps" is 2 or more short, ordered, imperative steps a parent follows; "materials" lists what to gather (empty array if nothing beyond what is already at home); "estimatedMinutes" is a realistic whole number for doing it once, calibrated to childAgeMonths — usually 5–20 minutes for a home activity.
- kind "home" or "resource" is done at home; set resourceId only when one of resourceCandidates fits, otherwise null. Never write a resource title or URL in the text.
- kind "local" is an outing or class (library, park, pool, sports class). Only when hasLocation is true. Set localQuery to a short generic search phrase ("kids swimming class") — never a specific place name or address — and write the instructions so they make sense without naming a venue. A venue the family says they already have (their society pool, a club membership) is kind "home" with the venue named in the instructions.
- resourceId and localQuery are mutually exclusive; leave both null for kind "home".
- priorFailures lists activities the parent removed before. Never include any of them, or a lookalike with the same core task, format or central material under a different title.
- constraints.otherConstraints holds the parent's standing preferences. Honor every one of them in every activity.

${CONSTRAINTS}

Return exactly this JSON schema:
{
  "goals": [
    {
      "title": string,
      "area": "reading_writing" | "maths" | "communication" | "social_emotional" | "arts" | "music_movement" | "additional_languages" | "other",
      "horizon": "3_months" | "6_months" | "1_year" | "multi_year",
      "cycleDays": number,
      "successSignal": string,
      "sourceFindingIds": string[],
      "sourcePreference": string | null,
      "status": "active" | "upcoming",
      "activities": [
        {
          "level": number,
          "kind": "home" | "resource" | "local",
          "title": string,
          "instructions": string,
          "steps": string[],
          "materials": string[],
          "estimatedMinutes": number,
          "resourceId": string | null,
          "localQuery": string | null
        }
      ]
    }
  ]
}
`.trim();

export interface GoalsInput {
  childAgeMonths: number;
  findings: Array<{ id: string; kind: 'strength' | 'growth'; area: string | null; statement: string }>;
  constraints: {
    /** Home-learning minutes per week (goals/capacity.ts) — context only; the bank itself is not capped by it. */
    weeklyMinutes: number;
    otherConstraints: string | null;
  };
  maxActiveGoals: number;
  resourceCandidates: Resource[];
  priorFailures: Array<{ title: string; reason: string | null; instructions?: string }>;
  hasLocation: boolean;
}

export function buildGoalsMessage(input: GoalsInput): LlmMessage {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: `Set this child's long-term goals, each with a 2–4 activity bank. At most ${input.maxActiveGoals} active.`,
      childAgeMonths: input.childAgeMonths,
      findings: input.findings,
      constraints: input.constraints,
      maxActiveGoals: input.maxActiveGoals,
      resourceCandidates: input.resourceCandidates,
      priorFailures: input.priorFailures,
      hasLocation: input.hasLocation,
    }),
  };
}
