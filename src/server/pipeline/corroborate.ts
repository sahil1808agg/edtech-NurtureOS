import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildCorroborateMessage, type CorroborateInput as PromptInput } from '../prompts/corroborate.js';
import { verifyQuote } from '../gates/quote.js';
import type { StageResult, CorroborationResult, NarrativeRow } from './types.js';

const CorroborateOutputSchema = z.object({
  results: z.array(
    z.object({
      n: z.number().int(),
      verdict: z.enum(['corroborated', 'not_mentioned', 'conflicting']),
      quote: z.string().nullable(),
      narrativeId: z.string().nullable(),
    }),
  ),
});

export type CorroborateInput = PromptInput;

const NOT_MENTIONED: CorroborationResult = { verdict: 'not_mentioned', quote: null, narrativeId: null };

/**
 * Checks every finding of a report against its teacher comments in one call.
 * Returns one result per input finding, in input order: each answer is
 * matched to its finding by number, and one that's missing or repeated counts
 * as not mentioned. A corroborated or conflicting verdict must quote a
 * comment — verifyQuote (gates/quote.ts) checks the quote is really in that
 * comment, ignoring whitespace and case, and downgrades it to not mentioned
 * otherwise.
 */
export async function runCorroborate(input: CorroborateInput, familyId?: string, requestId?: string): Promise<StageResult<CorroborationResult[]>> {
  if (input.findings.length === 0) {
    return { ok: true, value: [], meta: { promptVersion: 'none', modelDeployment: 'none', latencyMs: 0 } };
  }
  const result = await callModel('corroborate', buildCorroborateMessage(input), CorroborateOutputSchema, familyId, requestId);
  if (!result.ok) return result;
  return { ...result, value: matchResults(input.findings.length, result.value.results, input.narratives as NarrativeRow[]) };
}

export function matchResults(
  findingCount: number,
  results: Array<{ n: number; verdict: CorroborationResult['verdict']; quote: string | null; narrativeId: string | null }>,
  narratives: readonly NarrativeRow[],
): CorroborationResult[] {
  const byN = new Map<number, typeof results>();
  for (const r of results) byN.set(r.n, [...(byN.get(r.n) ?? []), r]);
  return Array.from({ length: findingCount }, (_, i) => {
    const found = byN.get(i + 1) ?? [];
    if (found.length !== 1) return NOT_MENTIONED;
    const { verdict, quote, narrativeId } = verifyQuote(found[0], narratives);
    return { verdict, quote, narrativeId };
  });
}
