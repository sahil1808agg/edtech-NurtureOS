import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildAnalyseMessage, type AnalyseInput as PromptInput } from '../prompts/analyse.js';
import type { StageResult, CandidateClaim } from './types.js';
import { isFindingArea } from '../../lib/finding-areas.js';

export interface AnalyseOutput {
  claims: CandidateClaim[];
  insufficientEvidence: boolean;
}

const AnalyseOutputSchema = z.object({
  claims: z.array(
    z.object({
      kind: z.enum(['strength', 'growth']),
      // Any string, checked in runAnalyse: an unrecognised area files the
      // claim under "other" rather than failing the response — a strict enum
      // here would make safeParse drop every claim over one bad area.
      area: z.string(),
      statement: z.string(),
      citedObservationIds: z.array(z.string()),
      reasoning: z.string(),
    })
  ),
  // No length limit here: safeParse would reject the whole response over one
  // extra claim. The cap (capClaims) trims after parsing instead.
  insufficientEvidence: z.boolean(),
});

export type AnalyseInput = PromptInput;

export async function runAnalyse(input: AnalyseInput, familyId?: string, requestId?: string): Promise<StageResult<AnalyseOutput>> {
  const msg = buildAnalyseMessage(input);
  const result = await callModel('analyse', msg, AnalyseOutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const claims = capClaims(result.value.claims.map(c => ({ ...c, area: isFindingArea(c.area) ? c.area : ('other' as const) })));
  return { ...result, value: { ...result.value, claims } };
}

/** Findings shown to the parent per report: at most this many per area, and this many in all (prompts/analyse.ts). */
export const MAX_CLAIMS_PER_AREA = 2;
export const MAX_CLAIMS = 10;

/** Keeps the first claims in the model's order — it puts the clearest first — within the per-area and total caps. */
export function capClaims<C extends { area: string }>(claims: C[]): C[] {
  const perArea = new Map<string, number>();
  const out: C[] = [];
  for (const c of claims) {
    if (out.length >= MAX_CLAIMS) break;
    const n = perArea.get(c.area) ?? 0;
    if (n >= MAX_CLAIMS_PER_AREA) continue;
    perArea.set(c.area, n + 1);
    out.push(c);
  }
  return out;
}
