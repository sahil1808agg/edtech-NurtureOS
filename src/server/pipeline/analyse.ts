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
  // No upper bound: the claim count follows the domain areas the observations
  // support, the same way the plan's activity count follows the findings.
  // A ceiling here would not trim — safeParse rejects the whole response, so an
  // over-long answer would cost every claim in it rather than the last one.
  insufficientEvidence: z.boolean(),
});

export type AnalyseInput = PromptInput;

export async function runAnalyse(input: AnalyseInput, familyId?: string, requestId?: string): Promise<StageResult<AnalyseOutput>> {
  const msg = buildAnalyseMessage(input);
  const result = await callModel('analyse', msg, AnalyseOutputSchema, familyId, requestId);
  if (!result.ok) return result;

  const claims = result.value.claims.map(c => ({ ...c, area: isFindingArea(c.area) ? c.area : ('other' as const) }));
  return { ...result, value: { ...result.value, claims } };
}
