import { serviceClient } from '../../lib/db/clients.js';
import type { GoalsOutput } from '../pipeline/goals.js';
import type { Goal, GoalCycle } from './goals.js';

// Previewed goal changes (migration 0025): the goals step's result for a
// child who already has goals, waiting for the parent to apply or keep their
// current goals. Written by the service role only.

export type ProposalStatus = 'pending' | 'applied' | 'discarded' | 'superseded';

export interface GoalProposal {
  id: string;
  familyId: string;
  childId: string;
  status: ProposalStatus;
  output: GoalsOutput;
  parentRequest: string | null;
  snapshot: string;
  modelDeployment: string;
  promptVersion: string;
}

const COLUMNS = 'id, family_id, child_id, status, output, parent_request, snapshot, model_deployment, prompt_version';

interface ProposalRowDb {
  id: string;
  family_id: string;
  child_id: string;
  status: ProposalStatus;
  output: GoalsOutput;
  parent_request: string | null;
  snapshot: string;
  model_deployment: string;
  prompt_version: string;
}

function fromRow(r: ProposalRowDb): GoalProposal {
  return {
    id: r.id,
    familyId: r.family_id,
    childId: r.child_id,
    status: r.status,
    output: r.output,
    parentRequest: r.parent_request,
    snapshot: r.snapshot,
    modelDeployment: r.model_deployment,
    promptVersion: r.prompt_version,
  };
}

/**
 * What a proposal was built on: the active goals as they stood (id, title,
 * area, cycle length) and which had a running cycle. Applying is refused if
 * this has changed — the proposal's keep/change/drop no longer means what
 * the parent saw.
 */
export function goalsSnapshot(goals: Pick<Goal, 'id' | 'title' | 'area' | 'cycleDays'>[], running: Pick<GoalCycle, 'goalId'>[]): string {
  const busy = new Set(running.map(c => c.goalId));
  return JSON.stringify(
    [...goals].sort((a, b) => a.id.localeCompare(b.id)).map(g => [g.id, g.title, g.area, g.cycleDays, busy.has(g.id)]),
  );
}

/** Saves a new pending proposal; any earlier pending one for the child is superseded. */
export async function createProposal(input: {
  familyId: string;
  childId: string;
  output: GoalsOutput;
  parentRequest: string | null;
  snapshot: string;
  modelDeployment: string;
  promptVersion: string;
}): Promise<GoalProposal> {
  const admin = serviceClient();
  const { error: supersedeError } = await admin
    .from('goal_proposals')
    .update({ status: 'superseded', decided_at: new Date().toISOString() })
    .eq('child_id', input.childId)
    .eq('status', 'pending');
  if (supersedeError) throw new Error(`superseding goal proposals for child ${input.childId}: ${supersedeError.message}`);

  const { data, error } = await admin
    .from('goal_proposals')
    .insert({
      family_id: input.familyId,
      child_id: input.childId,
      output: input.output,
      parent_request: input.parentRequest,
      snapshot: input.snapshot,
      model_deployment: input.modelDeployment,
      prompt_version: input.promptVersion,
    })
    .select(COLUMNS)
    .single();
  if (error || !data) throw new Error(`saving goal proposal for child ${input.childId}: ${error?.message}`);
  return fromRow(data as ProposalRowDb);
}

export async function getProposal(id: string): Promise<GoalProposal | null> {
  const { data, error } = await serviceClient().from('goal_proposals').select(COLUMNS).eq('id', id).maybeSingle();
  if (error) throw new Error(`fetching goal proposal ${id}: ${error.message}`);
  return data ? fromRow(data as ProposalRowDb) : null;
}

/**
 * Moves a pending proposal to its outcome. Returns false if it was no longer
 * pending (already applied, discarded or superseded) — so a double tap can't
 * apply it twice.
 */
export async function decideProposal(id: string, status: Exclude<ProposalStatus, 'pending'>): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('goal_proposals')
    .update({ status, decided_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id');
  if (error) throw new Error(`updating goal proposal ${id}: ${error.message}`);
  return (data ?? []).length > 0;
}
