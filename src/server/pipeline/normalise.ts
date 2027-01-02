import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildNormaliseMessage, type NormaliseInput as PromptInput, type NormaliseLabel } from '../prompts/normalise.js';
import type { StageResult } from './types.js';

export interface NormaliseMatch {
  /** A candidate skill code, or null when no skill fits (or the model gave no usable answer for this label). */
  skillId: string | null;
  confidence: number;
}

export interface NormaliseOutput {
  /** One per input label, in input order. */
  matches: NormaliseMatch[];
}

const NormaliseOutputSchema = z.object({
  observations: z.array(
    z.object({
      n: z.number().int(),
      skillId: z.string().nullable(),
      confidence: z.number().min(0).max(1),
    })
  ),
});

export type NormaliseInput = PromptInput;
export type { NormaliseLabel };

/** The key a label is matched under: the same text in a different subject or section is a different label. */
export function labelKey(l: NormaliseLabel): string {
  const part = (s: string | null) => (s ?? '').trim().toLowerCase();
  return `${part(l.subject)}|${part(l.section)}|${part(l.label)}`;
}

/**
 * Maps each label onto a skill. The answers name their label by number, so
 * each is matched by that number — never by position. A number that's
 * missing, out of range or answered twice leaves that label unmatched, as
 * does a code that isn't one of the candidates.
 */
export async function runNormalise(input: NormaliseInput, familyId?: string, requestId?: string): Promise<StageResult<NormaliseOutput>> {
  const msg = buildNormaliseMessage(input);
  const result = await callModel('normalise', msg, NormaliseOutputSchema, familyId, requestId);
  if (!result.ok) return result;
  return { ...result, value: { matches: matchByNumber(input.labels.length, result.value.observations, new Set(input.candidates.map(c => c.code))) } };
}

export function matchByNumber(
  labelCount: number,
  answers: Array<{ n: number; skillId: string | null; confidence: number }>,
  candidateCodes: Set<string>,
): NormaliseMatch[] {
  const byN = new Map<number, typeof answers>();
  for (const a of answers) byN.set(a.n, [...(byN.get(a.n) ?? []), a]);
  return Array.from({ length: labelCount }, (_, i) => {
    const found = byN.get(i + 1) ?? [];
    if (found.length !== 1) return { skillId: null, confidence: 0 };
    const a = found[0];
    return a.skillId && candidateCodes.has(a.skillId) ? { skillId: a.skillId, confidence: a.confidence } : { skillId: null, confidence: a.skillId ? 0 : a.confidence };
  });
}
