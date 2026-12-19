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
- Each goal belongs to exactly one area, using EXACTLY one of these codes: "reading_writing", "maths", "communication", "social_emotional", "arts", "music_movement", "additional_languages", "other". "music_movement" covers music, dance and all physical activity — sport, swimming, physical fitness, coordination; "other" is only for what fits none of the rest (e.g. science, chess).
- Goals come from both sides of the report:
  - Developing areas: goals for the most important "growth" findings, listed in sourceFindingIds. Related findings in the same area can share one goal.
  - Strengths: when there are "strength" findings, at least one goal builds on a strength — a stretch goal that takes what the child already does well further (e.g. a confident reader → "Read short chapter books on his own"), with those strength ids in sourceFindingIds. Doing more of what they're good at keeps the child motivated.
- What the parent asked for: when constraints.otherConstraints or parentRequest names something for the child to get better at or take up (a sport, physical fitness, an instrument, a language), it becomes its own goal (e.g. "swimming" → "Swim 10 metres confidently"; "physical fitness" → "Build stamina and strength through active play"), with sourcePreference set to the parent's words and sourceFindingIds empty unless a finding also fits. An activity the family enjoys doing together ("cooking together", "nature walks", "arts and crafts") is a way of doing things, not a goal: use it in the activities of the other goals (e.g. times tables while measuring ingredients) — it becomes its own goal only if the parent explicitly asks for a goal on it. A preference that is only a dislike or constraint ("no screens", "no glitter") is never a goal — just never violate it.
- A quality the parent names in their own words ("street smart", "confident speaker", "good with money") keeps those words in its goal's title (e.g. "Be street smart and handle everyday situations confidently"), with sourcePreference set to their words — never merge it into a goal about something else.
- A named competition, exam or programme the parent is aiming for (a Maths Olympiad, a music grade exam, a spelling bee) stays in the goal: name it in the title (e.g. "Get ready for the Maths Olympiad next year") and make its activities practise in that style (Olympiad-style puzzles and reasoning problems). Only the successSignal stays about the child's own progress (e.g. "solves 3 Olympiad-style puzzles a week and explains how"), never a rank or score. Never drop or soften the parent's ambition into something generic.
- Wishes about how the child grows rather than what they learn — "well-rounded", "find out what he wants to become", "choose his own path", "not pushed into one career" — are not goals of their own unless the parent explicitly asks for one. Never set a goal whose outcome is exploring, discovering interests, finding out what the child enjoys or choosing a path — it has nothing to practise and uses up a slot a real skill needs. Honour them in how goals and activities are chosen: keep goals spread across different areas, and vary activities so the child tries many kinds of things and the parent can see what they enjoy.
- horizon is how long the goal realistically takes for this child's age: "3_months", "6_months", "1_year" or "multi_year".
- cycleDays is how long one practice cycle should run before checking progress, 7–30: about 14 for skill practice (reading & writing, maths, communication, additional languages), about 30 for sport, music and movement, 14–21 for the rest.
- successSignal is what the parent will see when it is working, concrete enough to check at home at the end of a cycle (e.g. "writes 3 sentences in a row with capitals and full stops, unprompted"). Never a test score or a comparison with other children.

How many goals:
- maxActiveGoals is how many goals fit in the time the child has each week. Set AT MOST maxActiveGoals goals, every one with status "active" — the child works on all of them now. Never set extra goals for later; a developing area that doesn't fit simply has no goal yet (one is added when a goal is achieved or the parent asks).
- Choose in this priority order:
  1. goals the parent asked for (something to get better at or take up, or a goal they asked for explicitly);
  2. the most important developing areas;
  3. when maxActiveGoals is 2 or more, at least one strength-based goal.
- Do not invent goals just to fill slots. Fewer, well-chosen goals are better than many thin ones.

Updating existing goals (only when existingGoals is given):
- The child already has these goals and may be partway through them. Change as little as needed to reflect the parent's request (parentRequest), their preferences, and the current findings.
- Return every existing goal you keep, with its "existingGoalId" set and status "active". You may improve its title, horizon, cycleDays or successSignal, and its "activities" are only NEW activities to add to its bank (an empty array keeps the bank as it is; new ones continue its levels).
- New goals have "existingGoalId": null and a full bank of 2–4 activities.
- A parentRequest often mixes skills to work on with wishes about how the child grows (see "Wishes about how the child grows" above): only the skills can add or change goals; the wishes shape the activities.
- Before adding a goal, see whether an existing goal in the same area can be changed to cover the request (e.g. a social goal on taking turns → "Handle everyday situations with confidence"): change it rather than retire one goal and add another, so its progress is kept.
- List in "retiredGoalIds" the ids of existing goals that no longer fit — the parent asked to drop one, the findings no longer support it, or room is needed: kept goals plus new goals must still be at most maxActiveGoals, so to add a goal the parent asked for when there's no room, retire the least important existing goal (prefer one whose hasRunningCycle is false). An existing goal you neither return nor retire is kept unchanged.
- Never retire a goal that serves one of the parent's standing preferences in constraints.otherConstraints (e.g. "plenty of physically active activities" keeps the movement goal) unless the parent asks to drop it. When the parent asks for the child to be well-rounded, never narrow the set: keep at least as many different areas as before, as far as maxActiveGoals allows.
- Existing goals and new goals together still follow every rule above.

Goals the parent chose (only when chosenGoals is non-empty):
- The parent has already picked what the child should work on. Set exactly one goal per chosenGoals entry, in the same order, and no others — the "Goals come from both sides of the report" and "How many goals" rules above do not apply.
- Keep the parent's meaning. You may tidy the wording into an outcome under 12 words, but never change what it is about (e.g. "learn to swim" → "Swim 10 metres confidently").
- When an entry has an area, use it; otherwise pick the right one.
- sourcePreference is the entry's title exactly as given. sourceFindingIds lists findings that bear on the goal (often none).
- When findings bear on a goal, level 1 of its bank starts where they say the child is now; otherwise at what is typical for childAgeMonths.

Activity bank (2–4 activities per goal):
- Activities progress: "level" 1 is where the child is now, higher levels are harder steps toward the goal. Start at 1 and do not skip levels.
- Every activity must work directly on its own goal's area and outcome. Never reuse an activity, or one with the same title or core task, in two goals — each goal gets its own.
- Each activity: "instructions" is one or two sentences (what and why); "steps" is 2 or more short, ordered, imperative steps a parent follows; "materials" lists what to gather (empty array if nothing beyond what is already at home); "estimatedMinutes" is a realistic whole number for doing it once, calibrated to childAgeMonths — usually 5–20 minutes for a home activity.
- kind "home" or "resource" is done at home; set resourceId only when one of resourceCandidates fits, otherwise null. Never write a resource title or URL in the text.
- kind "local" is an outing or class (library, park, pool, sports class). Only when hasLocation is true. Set localQuery to a short generic search phrase ("kids swimming class") — never a specific place name or address — and write the instructions so they make sense without naming a venue. A venue the family says they already have (their society pool, a club membership) is kind "home" with the venue named in the instructions.
- Outings: when hasLocation is true, give 2–3 of the goals one outing each in their bank, where a real place genuinely adds something a home activity can't — a sports class or park for movement and fitness, a library storytime for reading, an art or craft class or museum for arts, a nature or science centre for science. Put the outing at level 1 or 2: it runs alongside home practice once a week, it is not a harder final step. Never more than one outing in a goal's bank — even a swimming or sport goal gets one weekly class or session, and its other activities are home practice (e.g. breathing and kicking drills at home).
- resourceId and localQuery are mutually exclusive; leave both null for kind "home".
- priorFailures lists activities the parent removed before. Never include any of them, or a lookalike with the same core task, format or central material under a different title.
- constraints.otherConstraints holds the parent's standing preferences. Honor every one of them in every activity.

${CONSTRAINTS}

Return exactly this JSON schema:
{
  "goals": [
    {
      "existingGoalId": string | null,
      "title": string,
      "area": "reading_writing" | "maths" | "communication" | "social_emotional" | "arts" | "music_movement" | "additional_languages" | "other",
      "horizon": "3_months" | "6_months" | "1_year" | "multi_year",
      "cycleDays": number,
      "successSignal": string,
      "sourceFindingIds": string[],
      "sourcePreference": string | null,
      "status": "active",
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
  ],
  "retiredGoalIds": string[]
}
`.trim();

/** A goal the child already has — given only when updating (update mode, spec 09 flow 5). */
export interface ExistingGoalInput {
  goalId: string;
  title: string;
  area: string;
  status: string;
  horizon: string;
  cycleDays: number;
  successSignal: string;
  sourceFindingIds: string[];
  sourcePreference: string | null;
  progressSummary: string | null;
  hasRunningCycle: boolean;
  activityTitles: string[];
}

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
  /** Update mode: the goals the child already has. Omitted when setting goals for the first time. */
  existingGoals?: ExistingGoalInput[];
  /** What the parent just asked for in their own words (e.g. "add a goal on physical fitness"), if anything. */
  parentRequest?: string | null;
  /** Goals the parent picked on the goal setup page (docs/specs/10-goals-first.md) — set exactly these. */
  chosenGoals?: ChosenGoalInput[];
}

/** A goal the parent picked: a suggestion they ticked (origin 'typical') or one they wrote ('parent'). */
export interface ChosenGoalInput {
  title: string;
  area: string | null;
  origin: 'typical' | 'parent';
}

export function buildGoalsMessage(input: GoalsInput): LlmMessage {
  const updating = (input.existingGoals?.length ?? 0) > 0;
  const chosen = input.chosenGoals ?? [];
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: chosen.length
        ? `Set exactly these ${chosen.length} goal(s) the parent chose, each with a 2–4 activity bank.`
        : updating
          ? `Update this child's long-term goals for the parent's request, keeping what still fits. At most ${input.maxActiveGoals} active.`
          : `Set this child's long-term goals, each with a 2–4 activity bank. At most ${input.maxActiveGoals} active.`,
      parentRequest: input.parentRequest ?? null,
      chosenGoals: chosen.map(c => ({ title: c.title, area: c.area })),
      existingGoals: input.existingGoals ?? [],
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
