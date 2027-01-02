import type { LlmMessage } from '../llm/types.js';
import type { NarrativeRow } from '../pipeline/types.js';

/**
 * Checks every finding from one report against the teacher's comments, in one
 * call (pipeline/corroborate.ts matches each answer to its finding by number).
 * A corroborated finding shows its quote on the report page; a conflicting one
 * is kept on record but hidden from the parent.
 *
 * Has its own rules rather than the shared CONSTRAINTS: those ask for
 * senIndicators and constructive framing, neither of which a checker does.
 */
const SYSTEM = `
You check each finding about a child against their teacher's written comments from the same school report, and say whether the comments support it, contradict it, or don't mention it.

The input:
- findings: each with a number (n), whether it's a strength or an area still developing (growth), its area, and its statement.
- narratives: the teacher's comments, each with an id and the subject it's under.

For each finding, pick one verdict:
- "corroborated": a comment supports the finding's main point. It can use other words; it just has to say the same thing about the same skill. For a growth finding, a comment saying the child is still working on that skill is support.
- "conflicting": a comment says the opposite about the same skill — the finding calls it a strength and the teacher describes it as a struggle, or the finding says it's still developing and the teacher says the child does it well and consistently.
- "not_mentioned": no comment is about that skill. Absence is never conflict.

Mixed comments ("reads well but needs to work on longer words") are common. Judge the finding's main point:
- If a comment supports the main point and adds a next step or another skill, it's "corroborated" ("reads well, needs longer words" supports "reads confidently").
- If one part supports and another part contradicts the same skill the finding is about, it's "conflicting" only when the contradiction is about the finding's main point; otherwise "corroborated".
- Praise for one skill never conflicts with a finding about a different skill.

Quotes:
- For "corroborated" and "conflicting", quote is the shortest part of one comment that shows it, one or two sentences, copied exactly as written (same words, same language). narrativeId is that comment's id.
- If you can't point to exact words, the verdict is "not_mentioned".
- For "not_mentioned", quote and narrativeId are null.

RULES:
1. Return exactly one entry per finding, with its n. Never skip or merge findings.
2. Judge only from the comments given. Never invent or reword a quote.
3. Your response must be valid JSON that exactly matches the schema below. No preamble, no markdown, no explanation outside the JSON object.

Return exactly this JSON schema:
{
  "results": [
    {
      "n": number,
      "verdict": "corroborated" | "not_mentioned" | "conflicting",
      "quote": string | null,
      "narrativeId": string | null
    }
  ]
}
`.trim();

export interface CorroborateFinding {
  kind: 'strength' | 'growth';
  area: string;
  statement: string;
}

export interface CorroborateInput {
  findings: CorroborateFinding[];
  narratives: Array<Pick<NarrativeRow, 'id' | 'subject' | 'text'>>;
}

export function buildCorroborateMessage(input: CorroborateInput): LlmMessage {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      instruction: `Check each of these ${input.findings.length} finding(s) against the teacher's comments.`,
      findings: input.findings.map((f, i) => ({ n: i + 1, kind: f.kind, area: f.area, statement: f.statement })),
      narratives: input.narratives,
    }),
  };
}
