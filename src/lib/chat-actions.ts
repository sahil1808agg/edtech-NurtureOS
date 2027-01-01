/**
 * Next-step buttons a message can carry in toolResults.actions — set by the
 * pipeline (e.g. report-analyse.ts puts "set_goals" on the findings message).
 * Unknown values are ignored, so the server can add actions before a surface
 * knows them. Shared by the app thread (ChatThread) and Slack
 * (server/channels/slack/format.ts); free of server imports.
 */
export type MessageAction = 'set_goals' | 'build_plan' | 'build_plan_anyway' | 'upload_report' | 'apply_goal_changes' | 'keep_goals' | 'see_today' | 'checkpoint_yes' | 'checkpoint_partly' | 'checkpoint_not_yet';

export const ACTION_LABEL: Record<MessageAction, string> = {
  // Opens goal setup (app) or the Choose goals form (Slack) — goals come only
  // from the parent (docs/specs/13-chosen-goals-only.md). The retired
  // 'update_goals' is now unknown, so old buttons for it no longer show.
  set_goals: 'Choose goals',
  build_plan: 'Build a plan',
  build_plan_anyway: 'Build a plan without a report',
  upload_report: 'Upload school report',
  apply_goal_changes: 'Apply these changes',
  keep_goals: 'Keep my current goals',
  see_today: 'See today’s activities',
  // A cycle's last-day checkpoint question (jobs/cycles-end.ts) — the message carries its cycleId.
  checkpoint_yes: 'Yes',
  checkpoint_partly: 'Partly',
  checkpoint_not_yet: 'Not yet',
};

/** Shown as an outline button next to the main one — the "no, leave it" choice. */
export const SECONDARY_ACTIONS = new Set<MessageAction>(['keep_goals', 'build_plan_anyway']);

export function isMessageAction(value: unknown): value is MessageAction {
  return typeof value === 'string' && value in ACTION_LABEL;
}

export function findActions(toolResults: unknown): MessageAction[] {
  if (!toolResults || typeof toolResults !== 'object') return [];
  const actions = (toolResults as { actions?: unknown }).actions;
  if (!Array.isArray(actions)) return [];
  return actions.filter(isMessageAction);
}

/** The goals preview a message's apply/keep buttons act on (migration 0025). */
export function findProposalId(toolResults: unknown): string | null {
  const proposalId = (toolResults as { proposalId?: unknown } | null)?.proposalId;
  return typeof proposalId === 'string' ? proposalId : null;
}

/** The checkpoint buttons, which answer one cycle's question rather than moving the chat on. */
export const CHECKPOINT_ACTIONS = new Set<MessageAction>(['checkpoint_yes', 'checkpoint_partly', 'checkpoint_not_yet']);

/** The cycle a checkpoint question's buttons answer (jobs/cycles-end.ts). */
export function findCycleId(toolResults: unknown): string | null {
  const cycleId = (toolResults as { cycleId?: unknown } | null)?.cycleId;
  return typeof cycleId === 'string' ? cycleId : null;
}
