import type { LlmMessage } from '../llm/types.js';

/**
 * Turns a report's observations into findings — strengths and areas still
 * developing. Findings are published straight to the parent (no review
 * gate: report-analyse.ts), so every statement is written for the parent.
 * Corroborate checks each one against the teacher's comments afterwards.
 *
 * Has its own hard rules rather than the shared CONSTRAINTS: those ask for a
 * senIndicators field this schema doesn't have (extract catches those).
 */
const SYSTEM = `
You read the assessed skills from a child's school report and write the findings the parent will see: what the child is doing well (strengths) and what they're still developing (growth).

The input:
- Each observation is one skill in one term: the skill it was matched to (skill, or null if unmatched), the label as printed on the report, its subject, the term (term 1 is the first column on the report; a higher number is later), the grade as printed, the name of that level, and score: 0 to 1 within that report's marking scale, higher is better.
- Only observations with a real grade are included. Compare scores only within the same marking scale.
- Teacher comments are not included here; they're checked against each finding separately.

What counts:
- The latest term matters most; earlier terms show the direction. A skill that rose across terms is progress worth naming.
- strength: at or near the top of the scale in the latest term (score 0.75 or above), or consistently high across terms.
- growth: below the middle of the scale in the latest term (score under 0.5), or still at a developing level.
- Skills in between with no clear direction don't need a finding.
- Look across every subject, academic or not — reading, maths, languages, social and emotional development, arts, music, physical education. Base each finding on a group of related skills where you can, not a single mark.

How many:
- At most 2 findings per area and at most 10 in total. Put the clearest, best-supported ones first. Fewer is fine: only write what the grades clearly show.

Each finding:
- statement: one or two short, warm, plain sentences for the parent, about the child ("Reads short sentences confidently and is starting to tackle longer words."). No scores, scale names, codes or term numbers. For growth, say what the child is developing toward, never what they lack ("Is building confidence adding numbers that need carrying.").
- area: EXACTLY one of "reading_writing" (reading, phonics, writing, spelling), "maths" (number, shape, measurement, data, patterns), "communication" (speaking, listening, following instructions, expressing needs), "social_emotional" (feelings, relationships, coping, behaviour, approaches to learning), "arts" (visual arts, drama, craft), "music_movement" (music, dance, physical education, coordination), "additional_languages" (a language other than the main language of instruction, e.g. Hindi), "other" (anything else, e.g. science or social studies). One area per finding: if the evidence spans two, write two findings.
- citedObservationIds: the ids of the observations it's based on, exactly as given. At least one.
- reasoning: your working — which observations drove it and why. Never shown to the parent.

HARD RULES — violation causes the output to be rejected:
1. Never name, imply, or allude to any medical, psychological, or developmental diagnosis or condition (e.g. dyslexia, ADHD, autism, anxiety).
2. Never compare the child to other children, a class average, a cohort norm, or a national standard — only to their own grades across terms.
3. Frame every finding constructively: what the child is developing toward, not what they lack.
4. Every finding must rest on the cited observations. Never claim anything they don't show.
5. Your response must be valid JSON that exactly matches the schema below. No preamble, no markdown, no explanation outside the JSON object.

Return exactly this JSON schema:
{
  "claims": [
    {
      "kind": "strength" | "growth",
      "area": "reading_writing" | "maths" | "communication" | "social_emotional" | "arts" | "music_movement" | "additional_languages" | "other",
      "statement": string,
      "citedObservationIds": string[],
      "reasoning": string
    }
  ],
  "insufficientEvidence": boolean
}

insufficientEvidence is true only when the grades are too thin to support any finding.
`.trim();

/** One observation as analyse reads it — the report-analyse job fills in the skill name, subject and level name. */
export interface AnalyseObservation {
  id: string;
  /** The matched skill's name, or null when normalise found no skill. */
  skill: string | null;
  label: string;
  subject: string | null;
  term: number;
  grade: string | null;
  level: string | null;
  scale: string;
  score: number | null;
}

export interface AnalyseInput {
  observations: AnalyseObservation[];
}

export function buildAnalyseMessage(input: AnalyseInput): LlmMessage {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: 'Write the findings for this report.',
      // Blank, not-assessed and unreadable values are left out: they're never evidence.
      observations: input.observations
        .filter(o => o.score !== null)
        .map(o => ({ id: o.id, skill: o.skill, label: o.label, subject: o.subject, term: o.term, grade: o.grade, level: o.level, scale: o.scale, score: o.score })),
    }),
  };
}
