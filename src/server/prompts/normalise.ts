import type { LlmMessage } from '../llm/types.js';

/**
 * Maps each skill label from a report card onto the skill list (the
 * ontology) — nothing else. Grades are converted in code (normaliseValue),
 * not here. Each label comes numbered, with the subject and section it sits
 * under, so "Reading" in English and "Reading" in Hindi are matched
 * separately, and each answer names its label's number (pipeline/normalise.ts
 * matches on it).
 *
 * Has its own rules rather than the shared CONSTRAINTS: those are about
 * diagnoses, comparisons and cited evidence, none of which a label matcher does.
 */
const SYSTEM = `
You match the skill labels from a child's school report card to a list of known skills.

Input:
- labels: each label as printed on the report, with the subject and section it sits under, and a number (n).
- candidates: the known skills, each with its code, its name, and labels already known to mean it (aliases).

For each label:
- Pick the candidate skill it measures, using the label together with its subject and section. Match on meaning, not exact wording: a label is a match when the skill clearly covers what it describes, even if it's more specific or uses other words ("Recalls addition and subtraction facts up to 20" is an addition-facts skill; "Uses standard tools and units to measure time" is a time skill). When one candidate names the label's exact idea (a label about skip counting and a "Skip Counting" skill), choose it over a broader one that only covers it loosely (patterns).
- Another language (e.g. Hindi): use that language's own skill when one fits ("Reading" under Hindi is a Hindi reading skill, not an English one). When none does, use the general language skill for the same ability ("Follow multi-step directions" under Hindi is the general following-directions skill).
- Return null only when no candidate covers the label, e.g. attendance ("Present", "Tardy") or an ability no skill is about. Don't stretch a label onto a skill about something else (a PE balance label is not a dance skill): an unmatched label is still kept with its grade, a wrong one is scored as the wrong skill.
- confidence (0.0–1.0) is how sure you are that the label measures that skill; for null, how sure you are that no candidate fits.

RULES:
1. Return exactly one entry per label, with its n. Never skip, merge or add labels.
2. Only ever return a skillId that is one of the candidates' codes, spelled exactly. Never invent a code.
3. Your response must be valid JSON that exactly matches the schema below. No preamble, no markdown, no explanation outside the JSON object.

Return exactly this JSON schema:
{
  "observations": [
    {
      "n": number,
      "skillId": string | null,
      "confidence": number
    }
  ]
}
`.trim();

/** One distinct label from the report: the same text under a different subject or section is a different label. */
export interface NormaliseLabel {
  label: string;
  subject: string | null;
  section: string | null;
}

export interface NormaliseInput {
  /** Picks which aliases come with the candidates (skill_aliases.board). */
  board: string;
  programme: string | null;
  candidates: Array<{ code: string; name: string; aliases: string[] }>;
  labels: NormaliseLabel[];
}

export function buildNormaliseMessage(input: NormaliseInput): LlmMessage {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: `Match each of these ${input.labels.length} label(s) to a candidate skill, or null.`,
      board: input.board,
      programme: input.programme,
      candidates: input.candidates,
      labels: input.labels.map((l, i) => ({ n: i + 1, label: l.label, subject: l.subject, section: l.section })),
    }),
  };
}
