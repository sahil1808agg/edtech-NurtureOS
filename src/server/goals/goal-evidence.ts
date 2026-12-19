import { isFindingArea, FINDING_AREAS, type FindingArea } from '../../lib/finding-areas.js';

/**
 * How a report's findings bear on each goal — docs/specs/10-goals-first.md §6.
 * Matched by area in code, no model call: a goal's evidence is every finding
 * in its area. Kept free of server imports so pages can use it too.
 */

export type GoalEvidenceStatus = 'needs_work' | 'going_well' | 'no_evidence';

export interface EvidenceFinding {
  id: string;
  kind: string;
  area: string | null;
  statement: string;
}

export interface GoalEvidence<F extends EvidenceFinding = EvidenceFinding> {
  status: GoalEvidenceStatus;
  strengths: F[];
  growth: F[];
}

export const GOAL_EVIDENCE_LABEL: Record<GoalEvidenceStatus, string> = {
  needs_work: 'Needs work',
  going_well: 'Going well',
  no_evidence: 'Not in this report',
};

/**
 * Per goal: the strength and growth findings in its area, and a status —
 * needs work if any finding there is still developing, going well if there
 * are only strengths, no evidence if the report says nothing about the area.
 * Several goals in one area share the same findings. Also returns the growth
 * areas no goal covers, in FINDING_AREAS order. Findings with no area
 * (saved before areas existed) match no goal.
 */
export function goalEvidence<F extends EvidenceFinding>(
  goals: Array<{ id: string; area: string }>,
  findings: F[],
): { byGoal: Map<string, GoalEvidence<F>>; uncoveredGrowthAreas: FindingArea[] } {
  const byGoal = new Map<string, GoalEvidence<F>>();
  for (const g of goals) {
    const inArea = findings.filter(f => f.area === g.area);
    const strengths = inArea.filter(f => f.kind === 'strength');
    const growth = inArea.filter(f => f.kind === 'growth');
    byGoal.set(g.id, {
      status: growth.length ? 'needs_work' : strengths.length ? 'going_well' : 'no_evidence',
      strengths,
      growth,
    });
  }

  const goalAreas = new Set(goals.map(g => g.area));
  const growthAreas = new Set(findings.filter(f => f.kind === 'growth' && isFindingArea(f.area)).map(f => f.area as FindingArea));
  const uncoveredGrowthAreas = FINDING_AREAS.filter(a => growthAreas.has(a) && !goalAreas.has(a));

  return { byGoal, uncoveredGrowthAreas };
}
