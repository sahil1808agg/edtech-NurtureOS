import { CONSTRAINTS } from './constraints.js';
import type { LlmMessage } from '../llm/types.js';

/**
 * Goals typical for a child's age, grade and board, offered to the parent
 * before any report (docs/specs/10-goals-first.md). The parent ticks the ones
 * they want; the goals prompt (goals.ts, chosen mode) then builds each one's
 * activity bank. Nothing here is about this particular child's performance —
 * there is no report yet.
 */
const SYSTEM = `
You suggest long-term learning goals a parent could choose for their child, before anything is known about how the child is doing. Suggest what children at this age, school grade and board typically work on at home alongside school. The parent picks the ones they want.

Suggestions:
- Give exactly 6 suggestions.
- title is an outcome the child works toward, in plain words a parent would use, under 12 words (e.g. "Read short sentences fluently", "Count and compare numbers to 100", "Take turns and share during play", "Swim 10 metres confidently"). Not an activity, not a school code.
- area is EXACTLY one of: "reading_writing", "maths", "communication", "social_emotional", "arts", "music_movement", "additional_languages", "other". "music_movement" covers music, dance and all physical activity (sport, swimming, fitness, coordination); "other" is only for what fits none of the rest (e.g. science, chess).
- Cover at least 3 different areas, and include at least one goal that is not academic: "social_emotional", "arts" or "music_movement".
- reason is one short sentence on why this goal suits the stage, phrased about the stage, not the child (e.g. "Grade 1 is when most reading moves from single words to short sentences."). Never say or imply this child is behind or ahead.
- Pitch each goal to the age (childAgeMonths), grade and board. When board is given, follow what that board's curriculum emphasises at this stage (e.g. IB PYP inquiry and play, CBSE foundational literacy and numeracy, Cambridge primary). When board is null, use age and grade only.
- city is only context for what is realistic (a sport, a language commonly spoken there). Never name a venue.
- preferences are the parent's standing wishes. When they name something for the child to take up or get better at, include a goal for it; never suggest anything a preference rules out.
- excludeTitles were suggested before; suggest different goals, not rewordings of them.

${CONSTRAINTS}

Return exactly this JSON schema:
{
  "suggestions": [
    {
      "title": string,
      "area": "reading_writing" | "maths" | "communication" | "social_emotional" | "arts" | "music_movement" | "additional_languages" | "other",
      "reason": string
    }
  ]
}
`.trim();

export interface GoalSuggestionsInput {
  childAgeMonths: number;
  grade: string;
  board: string | null;
  city: string | null;
  preferences: string | null;
  excludeTitles: string[];
}

export function buildGoalSuggestionsMessage(input: GoalSuggestionsInput): LlmMessage {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: 'Suggest 6 long-term goals typical for a child at this stage.',
      childAgeMonths: input.childAgeMonths,
      grade: input.grade,
      board: input.board,
      city: input.city,
      preferences: input.preferences,
      excludeTitles: input.excludeTitles,
    }),
  };
}
