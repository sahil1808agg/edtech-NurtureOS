import { serviceClient } from '../../lib/db/clients.js';

// Previewed goal changes (migration 0025). Since spec 13
// (docs/specs/13-chosen-goals-only.md) no new previews are made — goals are
// only added or dropped as the parent says — so this only closes old ones:
// "Apply" answers that the preview has expired, "Keep" discards it. The
// table stays until nothing reads it. Written by the service role only.

export type ProposalStatus = 'pending' | 'applied' | 'discarded' | 'superseded';

export interface GoalProposal {
  id: string;
  childId: string;
  status: ProposalStatus;
}

export async function getProposal(id: string): Promise<GoalProposal | null> {
  const { data, error } = await serviceClient().from('goal_proposals').select('id, child_id, status').eq('id', id).maybeSingle();
  if (error) throw new Error(`fetching goal proposal ${id}: ${error.message}`);
  return data ? { id: data.id, childId: data.child_id, status: data.status as ProposalStatus } : null;
}

/**
 * Moves a pending proposal to its outcome. Returns false if it was no longer
 * pending (already applied, discarded or superseded).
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
