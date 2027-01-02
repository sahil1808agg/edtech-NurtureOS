import type { PgBoss } from 'pg-boss';
import { runAnalyse } from '../../pipeline/analyse.js';
import type { AnalyseObservation } from '../../prompts/analyse.js';
import { getExtractionOutput, getSkillNamesById } from '../../db/observations.js';
import { levelName } from '../../../lib/ontology/scales.js';
import type { ObservationRow } from '../../pipeline/types.js';
import { runCorroborate } from '../../pipeline/corroborate.js';
import { citationGate } from '../../gates/citation.js';
import { sufficiencyGate, type SufficiencyThresholds, DEFAULT_SUFFICIENCY } from '../../gates/sufficiency.js';
import { getReport, updateReportStatus } from '../../db/reports.js';
import { getObservations, getNarratives, createFindingSet, publishFindingSet, saveFinding } from '../../db/findings.js';
import { buildFindingsSummaryForChat, buildFailureMessageForChat } from '../../chat/summarize.js';
import { postChatUpdate } from '../../chat/pipeline-updates.js';
import { getGoals, getActiveCycles } from '../../db/goals.js';
import { goalEvidence, type GoalEvidenceStatus } from '../../goals/goal-evidence.js';
import type { FindingArea } from '../../../lib/finding-areas.js';

export const QUEUE = 'report.analyse';

export async function createReportAnalyseQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, {
    retryLimit: 2,
    retryDelay: 15,
    expireInSeconds: 120,
  });
}

export interface ReportAnalyseJobData {
  reportId: string;
  requestId?: string;
}

function sufficiencyThresholdsFromEnv(): SufficiencyThresholds {
  return {
    minObservations: Number(process.env.SUFFICIENCY_MIN_OBSERVATIONS) || DEFAULT_SUFFICIENCY.minObservations,
    minSolidRatio: Number(process.env.SUFFICIENCY_MIN_SOLID_RATIO) || DEFAULT_SUFFICIENCY.minSolidRatio,
    minNarrativeChars: Number(process.env.SUFFICIENCY_MIN_NARRATIVE_CHARS) || DEFAULT_SUFFICIENCY.minNarrativeChars,
  };
}

// Analyse, Corroborate and the deterministic gate are combined into one job.
// findings.corroboration_status is NOT NULL, so a finding cannot be written
// until it has been corroborated — the LLD's "claim.corroborate, per candidate,
// parallel" fan-out (with a completion counter enqueueing report.gate) would
// need a new counter column that doesn't exist yet. This does the same three
// steps within one job instead of separate queues; the corroborate calls
// themselves do run in parallel (Promise.all below), just without a counter
// column to track cross-job completion.
export async function registerReportAnalyseWorker(boss: PgBoss): Promise<void> {
  await boss.work<ReportAnalyseJobData, unknown, { localConcurrency: 2; includeMetadata: true }>(QUEUE, { localConcurrency: 2, includeMetadata: true }, async ([job]) => {
    const { reportId, requestId } = job.data;
    const report = await getReport(reportId);
    const observations = await getObservations(reportId);
    const narratives = await getNarratives(reportId);
    const narrativeChars = narratives.reduce((sum, n) => sum + n.text.length, 0);

    const sufficiency = sufficiencyGate(observations, narrativeChars, sufficiencyThresholdsFromEnv());

    if (!sufficiency.pass) {
      const honestySetId = await createFindingSet({
        familyId: report.familyId,
        childId: report.childId,
        reportId,
        honestyPath: true,
        modelDeployment: 'none — deterministic honesty path',
        promptVersion: 'none',
        attemptsSince: job.createdOn,
      });
      // No review gate: the honesty path makes no claims about the child, so
      // there's nothing for a parent to confirm — it publishes immediately.
      await publishFindingSet(honestySetId);
      await updateReportStatus(reportId, 'published');
      await postChatUpdate(
        reportId,
        report.familyId,
        report.childId,
        buildFindingsSummaryForChat([], true),
        'complete',
        { report: { id: reportId, sourceType: report.sourceType } },
      );
      return;
    }

    const result = await runAnalyse({ observations: await forAnalyse(reportId, observations) }, report.familyId, requestId);

    if (!result.ok) {
      if (result.error.code === 'PROVIDER_ERROR' && result.error.retryable) {
        throw new Error(`provider error ${result.error.status}, retrying`);
      }
      await updateReportStatus(reportId, 'failed', JSON.stringify(result.error));
      await postChatUpdate(reportId, report.familyId, report.childId, buildFailureMessageForChat('failed'));
      return;
    }

    const validObservationIds = new Set(observations.map(o => o.id));
    const { kept } = citationGate(result.value.claims, validObservationIds);
    const honestyPath = result.value.insufficientEvidence || kept.length === 0;

    // Everything that can fail runs before the first write: a retry after a
    // finding set is saved (and published) would leave a duplicate set behind.
    const goals = await getGoals(report.childId, { statuses: ['active'] });
    const running = goals.length ? new Set((await getActiveCycles(report.childId)).map(c => c.goalId)) : new Set<string>();

    // One corroborate call checks every finding against the teacher's comments.
    // If it fails, the findings still rest on the grades, so they're kept as
    // "not mentioned" rather than dropped.
    const corroboration = await runCorroborate(
      {
        findings: kept.map(c => ({ kind: c.kind, area: c.area, statement: c.statement })),
        narratives: narratives.map(n => ({ id: n.id, subject: n.subject, text: n.text })),
      },
      report.familyId,
      requestId,
    );
    const verdicts = corroboration.ok ? corroboration.value : kept.map(() => ({ verdict: 'not_mentioned' as const, quote: null, narrativeId: null }));

    await updateReportStatus(reportId, 'analysed');
    const findingSetId = await createFindingSet({
      familyId: report.familyId,
      childId: report.childId,
      reportId,
      honestyPath,
      modelDeployment: result.meta.modelDeployment,
      promptVersion: result.meta.promptVersion,
      attemptsSince: job.createdOn,
    });

    const saved: { kind: 'strength' | 'growth'; area: FindingArea; statement: string }[] = [];

    for (const [index, claim] of kept.entries()) {
      await saveFinding({
        findingSetId,
        familyId: report.familyId,
        position: index + 1,
        claim,
        corroboration: verdicts[index],
      });
      // A finding the teacher's comments contradict is kept on record but never
      // shown to the parent — here, on the report page or the Report & plan tab.
      if (verdicts[index].verdict !== 'conflicting') saved.push({ kind: claim.kind, area: claim.area, statement: claim.statement });
    }

    // No review gate: gates (sufficiency/citation/corroboration) passed, so
    // the set publishes immediately rather than waiting on a parent/ops
    // decision. No plan is started here — a plan is only built when the
    // parent asks for one (the "Create a plan" button or chat), so a new or
    // re-analysed report never replaces a plan they're partway through.
    await publishFindingSet(findingSetId);
    await updateReportStatus(reportId, 'published');

    // A child who already has goals (goals first, docs/specs/10-goals-first.md)
    // sees what the report says about each one, matched by area — and, when a
    // goal has no plan yet, "Build a plan" now that it can start at their
    // level. A report never sets or changes goals — only the parent does
    // (docs/specs/13-chosen-goals-only.md).
    const usable = !honestyPath && saved.length > 0;
    let goalRows: Array<{ title: string; status: GoalEvidenceStatus }> | undefined;
    let actions: string[] = [];
    // What chat's message box prompts for next (lib/chat-next-step.ts); unset
    // when the report gave nothing to go on, so the prompt stays as it was.
    let nextStep: string | undefined;
    if (goals.length && usable) {
      const { byGoal } = goalEvidence(goals, saved.map((f, i) => ({ ...f, id: String(i) })));
      goalRows = goals.map(g => ({ title: g.title, status: byGoal.get(g.id)!.status }));
      const needsPlan = goals.some(g => !running.has(g.id));
      actions = needsPlan ? ['build_plan'] : [];
      nextStep = needsPlan ? 'build_plan' : 'plan_ready';
    } else if (usable) {
      actions = ['set_goals'];
      nextStep = 'set_goals';
    }

    await postChatUpdate(
      reportId,
      report.familyId,
      report.childId,
      buildFindingsSummaryForChat(saved, honestyPath, goalRows),
      'complete',
      // actions: buttons ChatThread shows under this message — "Choose goals"
      // when the child has none, else "Build a plan" if a goal has no plan.
      { report: { id: reportId, sourceType: report.sourceType }, actions, ...(nextStep ? { nextStep } : {}) },
    );
  });
}

/**
 * What analyse reads for each observation: the skill's name (not its id),
 * the subject it's under — taken from the stored extraction, since
 * observations don't keep it — and the printed grade with its level's name.
 */
async function forAnalyse(reportId: string, observations: ObservationRow[]): Promise<AnalyseObservation[]> {
  const [extraction, skillNames] = await Promise.all([
    getExtractionOutput(reportId),
    getSkillNamesById([...new Set(observations.map(o => o.skillId).filter((id): id is string => id !== null))]),
  ]);
  const ref = (label: string, r: { page: number; table?: number; row?: number; cell?: number }) =>
    JSON.stringify([label, r.page, r.table ?? null, r.row ?? null, r.cell ?? null]);
  const subjectByCell = new Map(extraction.cells.map(c => [ref(c.rawLabel, c.sourceRef), c.subject || null]));

  return observations.map(o => ({
    id: o.id,
    skill: o.skillId ? skillNames.get(o.skillId) ?? null : null,
    label: o.rawLabel,
    subject: subjectByCell.get(ref(o.rawLabel, o.sourceRef as { page: number })) ?? null,
    term: o.termIndex,
    grade: o.rawValue,
    level: levelName(o.scaleId, o.rawValue),
    scale: o.scaleId,
    score: o.normalised,
  }));
}
