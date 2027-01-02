import type { SupabaseClient } from '@supabase/supabase-js';

/** Report statuses that mean the pipeline is still working on it. */
export const REPORT_IN_PROGRESS = ['uploaded', 'extracted', 'normalised', 'analysed', 'in_review'];

export const REPORT_STAGE: Record<string, string> = {
  uploaded: 'Reading the report',
  extracted: 'Matching skills',
  normalised: 'Looking for patterns',
  analysed: 'Checking against the teacher’s comments',
  in_review: 'Waiting for a person to review',
  published: 'Ready',
  held: 'Not enough to go on',
  failed: 'Could not be read',
};

export interface JourneyReport {
  id: string;
  status: string;
  term_label: string | null;
  academic_year: string | null;
  created_at: string;
}

export interface ChildJourney {
  reports: JourneyReport[];
  /** A goal has a cycle running — the plan is ready (docs/specs/14-remove-old-plans.md). */
  planReady: boolean;
  reportInProgress: boolean;
  hasPublishedReport: boolean;
  /** The child has long-term goals (docs/specs/09-goals-and-cycles.md). */
  hasGoals: boolean;
  /** At least one goal has a cycle running. */
  hasActiveCycles: boolean;
}

/**
 * Where a parent is in the journey for one child: add child → upload report →
 * plan → Today. Shared by the Today tab's step tracker and the Report & plan
 * tab so both describe the same state the same way.
 */
export async function loadChildJourney(db: SupabaseClient, childId: string, familyId: string): Promise<ChildJourney> {
  const { data: reports } = await db
    .from('reports')
    .select('id, status, term_label, academic_year, created_at')
    .eq('child_id', childId)
    .eq('family_id', familyId)
    .order('created_at', { ascending: false });
  const [{ count: goalCount }, { count: cycleCount }] = await Promise.all([
    db.from('child_goals').select('id', { count: 'exact', head: true }).eq('child_id', childId),
    db.from('goal_cycles').select('id', { count: 'exact', head: true }).eq('child_id', childId).eq('status', 'active'),
  ]);
  const hasGoals = (goalCount ?? 0) > 0;
  const hasActiveCycles = (cycleCount ?? 0) > 0;

  const reportList = (reports ?? []) as JourneyReport[];
  const hasPublishedReport = reportList.some((r) => r.status === 'published');

  return {
    reports: reportList,
    planReady: hasActiveCycles,
    reportInProgress: reportList.some((r) => REPORT_IN_PROGRESS.includes(r.status)),
    hasPublishedReport,
    hasGoals,
    hasActiveCycles,
  };
}
