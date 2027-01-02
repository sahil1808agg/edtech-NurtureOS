import { z } from 'zod';
import { callModel } from '../llm/client.js';
import { buildExtractMessage } from '../prompts/extract.js';
import type { StageResult, SourceRef } from './types.js';

export interface ExtractedCell {
  rawLabel: string;
  section: string | null;
  subject: string;
  /** termIndex counts the table's term columns from 1; termLabel is the column heading as printed, if any. */
  values: Array<{ termIndex: number; termLabel?: string | null; rawValue: string | null }>;
  sourceRef: SourceRef & { table: number; row: number; cell: number };
  confidence: number;
}

export interface ExtractOutput {
  cells: ExtractedCell[];
  narratives: Array<{ subject: string | null; text: string; sourceRef: SourceRef }>;
  scaleHint: string | null;
  senIndicators: string[];
}

const SourceRefSchema = z.object({
  page: z.number().int(),
  table: z.number().int().optional(),
  row: z.number().int().optional(),
  cell: z.number().int().optional(),
});

const ExtractOutputSchema = z.object({
  cells: z.array(
    z.object({
      rawLabel: z.string(),
      section: z.string().nullable(),
      subject: z.string(),
      values: z.array(z.object({ termIndex: z.number().int(), termLabel: z.string().nullable().optional(), rawValue: z.string().nullable() })),
      sourceRef: SourceRefSchema,
      confidence: z.number().min(0).max(1),
    })
  ),
  narratives: z.array(
    z.object({
      subject: z.string().nullable(),
      text: z.string(),
      sourceRef: SourceRefSchema,
    })
  ),
  scaleHint: z.string().nullable(),
  senIndicators: z.array(z.string()),
});

export interface ExtractInput {
  reportId: string;
  pdfBuffer?: Buffer;
  images?: string[];
}

export async function runExtract(input: ExtractInput, familyId?: string, requestId?: string): Promise<StageResult<ExtractOutput>> {
  const msg = buildExtractMessage(input.pdfBuffer, input.images);
  const result = await callModel('extract', msg, ExtractOutputSchema, familyId, requestId);

  if (!result.ok) return result;
  result.value = oneBasedPages(result.value);

  if (result.value.senIndicators.length > 0) {
    return {
      ok: false,
      error: { code: 'SEN_DETECTED', indicators: result.value.senIndicators },
      meta: result.meta,
    };
  }

  const confidenceThreshold = parseFloat(process.env.EXTRACTION_CONFIDENCE_THRESHOLD ?? '0.85');
  const lowConf = result.value.cells.find(c => c.confidence < confidenceThreshold);
  if (lowConf) {
    return {
      ok: false,
      error: { code: 'LOW_CONFIDENCE', field: lowConf.rawLabel, confidence: lowConf.confidence },
      meta: result.meta,
    };
  }

  return result as StageResult<ExtractOutput>;
}

/**
 * Page numbers count from 1 (prompts/extract.ts), but some models count from
 * 0 — seen with meta/muse-ember, which put every citation one page early. If
 * any page comes back as 0, the whole output is counted from 0, so every page
 * is moved up by one. Pages are only ever shifted all together.
 */
export function oneBasedPages<T extends { cells: Array<{ sourceRef: { page: number } }>; narratives: Array<{ sourceRef: { page: number } }> }>(output: T): T {
  const refs = [...output.cells.map(c => c.sourceRef), ...output.narratives.map(n => n.sourceRef)];
  if (!refs.some(r => r.page === 0)) return output;
  return {
    ...output,
    cells: output.cells.map(c => ({ ...c, sourceRef: { ...c.sourceRef, page: c.sourceRef.page + 1 } })),
    narratives: output.narratives.map(n => ({ ...n, sourceRef: { ...n.sourceRef, page: n.sourceRef.page + 1 } })),
  };
}
