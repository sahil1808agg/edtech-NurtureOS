import type { PgBoss } from 'pg-boss';
import { runNormalise, labelKey, type NormaliseLabel } from '../../pipeline/normalise.js';
import { normaliseValue } from '../../../lib/ontology/scales.js';
import { getReport, updateReportStatus } from '../../db/reports.js';
import { buildFailureMessageForChat } from '../../chat/summarize.js';
import { postChatUpdate } from '../../chat/pipeline-updates.js';
import { getBoss } from '../boss.js';
import { QUEUE as ANALYSE_QUEUE } from './report-analyse.js';
import {
  getExtractionOutput,
  getScaleBoard,
  getSkillCandidates,
  getSkillIdsByCode,
  saveObservations,
  type ObservationInsert,
} from '../../db/observations.js';

export const QUEUE = 'report.normalise';

export async function createReportNormaliseQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, {
    retryLimit: 2,
    retryDelay: 10,
    expireInSeconds: 90,
  });
}

export interface ReportNormaliseJobData {
  reportId: string;
  requestId?: string;
}

export async function registerReportNormaliseWorker(boss: PgBoss): Promise<void> {
  await boss.work<ReportNormaliseJobData>(QUEUE, { localConcurrency: 2 }, async ([job]) => {
    const { reportId, requestId } = job.data;
    const report = await getReport(reportId);
    const extraction = await getExtractionOutput(reportId);

    const scaleId = extraction.scaleHint;
    if (!scaleId) {
      await updateReportStatus(reportId, 'failed', 'UNKNOWN_SCALE: extraction produced no scaleHint');
      await postChatUpdate(reportId, report.familyId, report.childId, buildFailureMessageForChat('failed'));
      return;
    }

    const board = await getScaleBoard(scaleId);
    if (!board) {
      await updateReportStatus(reportId, 'failed', `UNKNOWN_SCALE: no scales row for "${scaleId}"`);
      await postChatUpdate(reportId, report.familyId, report.childId, buildFailureMessageForChat('failed'));
      return;
    }

    const candidates = await getSkillCandidates(board);
    // One entry per distinct label in its subject and section: "Reading" under
    // English and under Hindi are matched separately.
    const labels = new Map<string, NormaliseLabel>();
    for (const c of extraction.cells) {
      const l = { label: c.rawLabel, subject: c.subject || null, section: c.section };
      labels.set(labelKey(l), l);
    }
    const labelList = [...labels.values()];

    const result = await runNormalise({ board, programme: null, candidates, labels: labelList }, report.familyId, requestId);

    if (!result.ok) {
      if (result.error.code === 'PROVIDER_ERROR' && result.error.retryable) {
        throw new Error(`provider error ${result.error.status}, retrying`);
      }
      await updateReportStatus(reportId, 'failed', JSON.stringify(result.error));
      await postChatUpdate(reportId, report.familyId, report.childId, buildFailureMessageForChat('failed'));
      return;
    }

    const skillIdByCode = await getSkillIdsByCode(
      result.value.matches.map(m => m.skillId).filter((s): s is string => s !== null),
    );
    const matchByKey = new Map(labelList.map((l, i) => [labelKey(l), result.value.matches[i]]));

    // Normalise (the LLM call) only maps rawLabel -> skillId. The actual raw ->
    // 0..1 conversion is deterministic (normaliseValue), not a model judgment —
    // this is where per-term ObservationRow rows actually get assembled.
    const observations: ObservationInsert[] = [];
    for (const cell of extraction.cells) {
      const mapping = matchByKey.get(labelKey({ label: cell.rawLabel, subject: cell.subject || null, section: cell.section }));
      const skillUuid = mapping?.skillId ? skillIdByCode.get(mapping.skillId) ?? null : null;

      for (const v of cell.values) {
        const { normalised, isAmbiguous } = normaliseValue(scaleId, v.rawValue);
        observations.push({
          id: crypto.randomUUID(),
          familyId: report.familyId,
          childId: report.childId,
          reportId,
          skillId: skillUuid,
          rawLabel: cell.rawLabel,
          scaleId,
          termIndex: v.termIndex,
          rawValue: v.rawValue,
          normalised,
          isAmbiguous,
          // Matched: how sure the skill match is. Unmatched: how sure extract read it.
          confidence: mapping?.skillId ? mapping.confidence : cell.confidence,
          sourceRef: cell.sourceRef,
        });
      }
    }

    await saveObservations(reportId, observations);
    await updateReportStatus(reportId, 'normalised');
    await postChatUpdate(reportId, report.familyId, report.childId, 'Working out what this means for your child…', 'pending');

    // Analyse is the last automatic stage: it ends at 'in_review', where a
    // human takes over. Nothing downstream of that is ever auto-enqueued.
    await (await getBoss()).send(ANALYSE_QUEUE, { reportId, requestId });
  });
}
