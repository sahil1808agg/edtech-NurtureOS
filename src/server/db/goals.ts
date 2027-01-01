import { serviceClient } from '../../lib/db/clients.js';
import type { FindingArea } from '../../lib/finding-areas.js';
import { addDays } from './dates.js';

// Long-term goals and short-term cycles (migration 0022). See
// docs/specs/09-goals-and-cycles.md. Every write here runs as the service
// role — parents only ever read these tables (RLS family_read).

export type GoalHorizon = '6_months' | '1_year' | 'multi_year';
export type GoalStatus = 'active' | 'upcoming' | 'achieved' | 'retired';
export type GoalActivityStatus = 'active' | 'removed';
export type GoalActivityKind = 'home' | 'resource' | 'local';
export type CycleStatus = 'active' | 'completed';
/** Where a goal came from (migration 0024): a suggestion the parent picked, the parent's own words, or report findings. */
export type GoalOrigin = 'typical' | 'parent' | 'report';

export interface GoalActivity {
  id: string;
  goalId: string;
  kind: GoalActivityKind;
  title: string;
  instructions: string;
  steps: string[];
  materials: string[];
  estimatedMinutes: number | null;
  resourceId: string | null;
  localQuery: string | null;
  localPlace: unknown | null;
  level: number;
  status: GoalActivityStatus;
}

export interface Goal {
  id: string;
  familyId: string;
  childId: string;
  goalSetId: string;
  title: string;
  area: FindingArea;
  horizon: GoalHorizon;
  cycleDays: number;
  successSignal: string;
  sourceFindingIds: string[];
  sourcePreference: string | null;
  origin: GoalOrigin;
  status: GoalStatus;
  progressSummary: string | null;
  position: number;
  /** Every bank activity, removed ones included — callers filter on status. */
  activities: GoalActivity[];
}

/** What happened in a cycle, recorded when it ends (spec 09, flow 4). */
/** The three checkpoint buttons (migration 0029). */
export type CheckpointAnswer = 'yes' | 'partly' | 'not_yet';
export const CHECKPOINT_ANSWER_LABEL: Record<CheckpointAnswer, string> = { yes: 'Yes', partly: 'Partly', not_yet: 'Not yet' };

export interface CycleOutcome {
  activities: Array<{ goalActivityId: string; title: string; scheduled: number; done: number; skipped: number }>;
  removedActivityIds: string[];
  parentNotes: string | null;
  checkpointAnswer: string | null;
}

export interface CycleActivity {
  goalActivityId: string;
  timesPerWeek: number;
}

export interface GoalCycle {
  id: string;
  goalId: string;
  familyId: string;
  childId: string;
  cycleNo: number;
  /** First day of the cycle. */
  startDate: string;
  /** Last day of the cycle, inclusive: startDate + cycleDays - 1. */
  endDate: string;
  focus: string;
  checkpoint: string;
  status: CycleStatus;
  outcome: CycleOutcome | null;
  /** The parent's tap on the last day's checkpoint question (migration 0029), if any. */
  checkpointAnswer: CheckpointAnswer | null;
  /** When the cycle-end job asked it — set once, so it's asked once. */
  checkpointAskedAt: string | null;
  activities: CycleActivity[];
}

const GOAL_COLUMNS =
  'id, family_id, child_id, goal_set_id, title, area, horizon, cycle_days, success_signal, source_finding_ids, source_preference, origin, status, progress_summary, position';
const ACTIVITY_COLUMNS =
  'id, goal_id, kind, title, instructions, steps, materials, estimated_minutes, resource_id, local_query, local_place, level, status';
const CYCLE_COLUMNS =
  'id, goal_id, family_id, child_id, cycle_no, start_date, end_date, focus, checkpoint, status, outcome, checkpoint_answer, checkpoint_asked_at, cycle_activities(goal_activity_id, times_per_week)';

interface GoalActivityRowDb {
  id: string;
  goal_id: string;
  kind: GoalActivityKind;
  title: string;
  instructions: string;
  steps: string[] | null;
  materials: string[] | null;
  estimated_minutes: number | null;
  resource_id: string | null;
  local_query: string | null;
  local_place: unknown | null;
  level: number;
  status: GoalActivityStatus;
}

interface GoalRowDb {
  id: string;
  family_id: string;
  child_id: string;
  goal_set_id: string;
  title: string;
  area: FindingArea;
  horizon: GoalHorizon;
  cycle_days: number;
  success_signal: string;
  source_finding_ids: string[] | null;
  source_preference: string | null;
  origin: GoalOrigin;
  status: GoalStatus;
  progress_summary: string | null;
  position: number;
}

interface CycleRowDb {
  id: string;
  goal_id: string;
  family_id: string;
  child_id: string;
  cycle_no: number;
  start_date: string;
  end_date: string;
  focus: string;
  checkpoint: string;
  status: CycleStatus;
  outcome: CycleOutcome | null;
  checkpoint_answer: CheckpointAnswer | null;
  checkpoint_asked_at: string | null;
  cycle_activities: Array<{ goal_activity_id: string; times_per_week: number }> | null;
}

function activityFromRow(row: GoalActivityRowDb): GoalActivity {
  return {
    id: row.id,
    goalId: row.goal_id,
    kind: row.kind,
    title: row.title,
    instructions: row.instructions,
    steps: row.steps ?? [],
    materials: row.materials ?? [],
    estimatedMinutes: row.estimated_minutes,
    resourceId: row.resource_id,
    localQuery: row.local_query,
    localPlace: row.local_place,
    level: row.level,
    status: row.status,
  };
}

function goalFromRow(row: GoalRowDb, activities: GoalActivity[]): Goal {
  return {
    id: row.id,
    familyId: row.family_id,
    childId: row.child_id,
    goalSetId: row.goal_set_id,
    title: row.title,
    area: row.area,
    horizon: row.horizon,
    cycleDays: row.cycle_days,
    successSignal: row.success_signal,
    sourceFindingIds: row.source_finding_ids ?? [],
    sourcePreference: row.source_preference,
    origin: row.origin,
    status: row.status,
    progressSummary: row.progress_summary,
    position: row.position,
    activities,
  };
}

function cycleFromRow(row: CycleRowDb): GoalCycle {
  return {
    id: row.id,
    goalId: row.goal_id,
    familyId: row.family_id,
    childId: row.child_id,
    cycleNo: row.cycle_no,
    startDate: row.start_date,
    endDate: row.end_date,
    focus: row.focus,
    checkpoint: row.checkpoint,
    status: row.status,
    outcome: row.outcome,
    checkpointAnswer: row.checkpoint_answer,
    checkpointAskedAt: row.checkpoint_asked_at,
    activities: (row.cycle_activities ?? []).map(a => ({ goalActivityId: a.goal_activity_id, timesPerWeek: a.times_per_week })),
  };
}

function activityToRow(goalId: string, familyId: string, childId: string, a: NewGoalActivity) {
  return {
    goal_id: goalId,
    family_id: familyId,
    child_id: childId,
    kind: a.kind,
    title: a.title,
    instructions: a.instructions,
    steps: a.steps,
    materials: a.materials,
    estimated_minutes: a.estimatedMinutes,
    resource_id: a.resourceId ?? null,
    local_query: a.localQuery ?? null,
    local_place: a.localPlace ?? null,
    level: a.level,
  };
}

// ---------- Goal sets and goals ----------

export interface CreateGoalSetInput {
  familyId: string;
  childId: string;
  mode: 'create' | 'update';
  modelDeployment: string;
  promptVersion: string;
}

export async function createGoalSet(input: CreateGoalSetInput): Promise<string> {
  const { data, error } = await serviceClient()
    .from('goal_sets')
    .insert({
      family_id: input.familyId,
      child_id: input.childId,
      mode: input.mode,
      model_deployment: input.modelDeployment,
      prompt_version: input.promptVersion,
    })
    .select('id')
    .single();

  if (error || !data) throw new Error(`creating goal_set for child ${input.childId}: ${error?.message}`);
  return data.id;
}

export interface NewGoalActivity {
  kind: GoalActivityKind;
  title: string;
  instructions: string;
  steps: string[];
  materials: string[];
  estimatedMinutes: number | null;
  resourceId?: string | null;
  localQuery?: string | null;
  localPlace?: unknown | null;
  level: number;
}

export interface NewGoal {
  title: string;
  area: FindingArea;
  horizon: GoalHorizon;
  cycleDays: number;
  successSignal: string;
  sourceFindingIds: string[];
  sourcePreference: string | null;
  /** Defaults to 'report'. */
  origin?: GoalOrigin;
  status: GoalStatus;
  activities: NewGoalActivity[];
}

/**
 * Saves a goal set's goals and their activity banks, positions following the
 * input order. supabase-js has no transactions, so if the activities fail to
 * save the goals just inserted are deleted again rather than left without a
 * bank.
 */
export async function saveGoals(goalSetId: string, familyId: string, childId: string, goals: NewGoal[], firstPosition = 1): Promise<Goal[]> {
  const admin = serviceClient();
  const { data: goalRows, error: goalError } = await admin
    .from('child_goals')
    .insert(
      goals.map((g, i) => ({
        family_id: familyId,
        child_id: childId,
        goal_set_id: goalSetId,
        title: g.title,
        area: g.area,
        horizon: g.horizon,
        cycle_days: g.cycleDays,
        success_signal: g.successSignal,
        source_finding_ids: g.sourceFindingIds,
        source_preference: g.sourcePreference,
        origin: g.origin ?? 'report',
        status: g.status,
        position: firstPosition + i,
      })),
    )
    .select(GOAL_COLUMNS)
    .order('position');

  if (goalError || !goalRows) throw new Error(`saving goals for goal_set ${goalSetId}: ${goalError?.message}`);

  const rows = goalRows as GoalRowDb[];
  const activityRows = rows.flatMap((row, i) => goals[i].activities.map(a => activityToRow(row.id, familyId, childId, a)));

  const { data: savedActivities, error: activityError } = activityRows.length
    ? await admin.from('goal_activities').insert(activityRows).select(ACTIVITY_COLUMNS)
    : { data: [], error: null };

  if (activityError || !savedActivities) {
    await admin.from('child_goals').delete().in('id', rows.map(r => r.id));
    throw new Error(`saving goal activities for goal_set ${goalSetId}: ${activityError?.message}`);
  }

  // Bank in level order, same as getGoals returns it.
  const activities = (savedActivities as GoalActivityRowDb[]).map(activityFromRow).sort((a, b) => a.level - b.level);
  return rows.map(row => goalFromRow(row, activities.filter(a => a.goalId === row.id)));
}

/** A child's goals with their activity banks, in position order. Defaults to every status. */
export async function getGoals(childId: string, opts: { statuses?: GoalStatus[] } = {}): Promise<Goal[]> {
  let query = serviceClient()
    .from('child_goals')
    .select(`${GOAL_COLUMNS}, goal_activities(${ACTIVITY_COLUMNS})`)
    .eq('child_id', childId)
    .order('position');

  if (opts.statuses) query = query.in('status', opts.statuses);

  const { data, error } = await query;
  if (error) throw new Error(`fetching goals for child ${childId}: ${error.message}`);

  return ((data ?? []) as Array<GoalRowDb & { goal_activities: GoalActivityRowDb[] | null }>).map(row =>
    goalFromRow(
      row,
      (row.goal_activities ?? []).map(activityFromRow).sort((a, b) => a.level - b.level),
    ),
  );
}

/** Whether the child has moved to goals — old plans are hidden from then on (spec 09, Migration). */
export async function childHasGoals(childId: string): Promise<boolean> {
  const { count, error } = await serviceClient()
    .from('child_goals')
    .select('id', { count: 'exact', head: true })
    .eq('child_id', childId);

  if (error) throw new Error(`checking goals for child ${childId}: ${error.message}`);
  return (count ?? 0) > 0;
}

export interface UpdateGoalInput {
  title?: string;
  horizon?: GoalHorizon;
  cycleDays?: number;
  successSignal?: string;
  sourcePreference?: string | null;
  status?: GoalStatus;
  progressSummary?: string | null;
}

/** Direct edits — cycle length, horizon, status, progress — with no model call (spec 09, flow 5). */
export async function updateGoal(goalId: string, patch: UpdateGoalInput): Promise<void> {
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.title !== undefined) update.title = patch.title;
  if (patch.horizon !== undefined) update.horizon = patch.horizon;
  if (patch.cycleDays !== undefined) update.cycle_days = patch.cycleDays;
  if (patch.successSignal !== undefined) update.success_signal = patch.successSignal;
  if (patch.sourcePreference !== undefined) update.source_preference = patch.sourcePreference;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.progressSummary !== undefined) update.progress_summary = patch.progressSummary;

  const { error } = await serviceClient().from('child_goals').update(update).eq('id', goalId);
  if (error) throw new Error(`updating goal ${goalId}: ${error.message}`);
}

// ---------- Activity bank ----------

/** Adds activities to an existing goal's bank — e.g. the one new activity a cycle call may add. */
export async function addGoalActivities(goal: Pick<Goal, 'id' | 'familyId' | 'childId'>, activities: NewGoalActivity[]): Promise<GoalActivity[]> {
  if (activities.length === 0) return [];
  const { data, error } = await serviceClient()
    .from('goal_activities')
    .insert(activities.map(a => activityToRow(goal.id, goal.familyId, goal.childId, a)))
    .select(ACTIVITY_COLUMNS);

  if (error || !data) throw new Error(`adding activities to goal ${goal.id}: ${error?.message}`);
  return (data as GoalActivityRowDb[]).map(activityFromRow);
}

/**
 * Removes an activity from its goal's bank and records it in
 * removed_activities (migration 0019), so no later goal or cycle suggests it
 * again. Its future days are dropped by the scheduling code, not here.
 */
export async function removeGoalActivity(activityId: string): Promise<void> {
  const admin = serviceClient();
  const { data: activity, error } = await admin
    .from('goal_activities')
    .update({ status: 'removed' })
    .eq('id', activityId)
    .select('family_id, child_id, title, instructions')
    .single();

  if (error || !activity) throw new Error(`removing goal activity ${activityId}: ${error?.message ?? 'not found'}`);

  const { error: recordError } = await admin.from('removed_activities').upsert(
    { family_id: activity.family_id, child_id: activity.child_id, title: activity.title, instructions: activity.instructions },
    { onConflict: 'child_id,title', ignoreDuplicates: true },
  );
  if (recordError) throw new Error(`recording removal of goal activity ${activityId}: ${recordError.message}`);
}

// ---------- Cycles ----------

export interface CreateCycleInput {
  goal: Pick<Goal, 'id' | 'familyId' | 'childId' | 'cycleDays'>;
  startDate: string;
  focus: string;
  checkpoint: string;
  activities: CycleActivity[];
  modelDeployment: string;
  promptVersion: string;
}

/**
 * Starts the goal's next cycle (cycle_no = previous + 1), running
 * goal.cycleDays from startDate inclusive. The database allows one active
 * cycle per goal, so the previous one must be completed first
 * (completeCycle). As with saveGoals, a failed activities insert deletes the
 * cycle again.
 */
export async function createCycle(input: CreateCycleInput): Promise<GoalCycle> {
  const admin = serviceClient();
  const previous = await getLatestCycle(input.goal.id);

  const { data: cycle, error } = await admin
    .from('goal_cycles')
    .insert({
      goal_id: input.goal.id,
      family_id: input.goal.familyId,
      child_id: input.goal.childId,
      cycle_no: (previous?.cycleNo ?? 0) + 1,
      start_date: input.startDate,
      end_date: addDays(input.startDate, input.goal.cycleDays - 1),
      focus: input.focus,
      checkpoint: input.checkpoint,
      model_deployment: input.modelDeployment,
      prompt_version: input.promptVersion,
    })
    .select('id')
    .single();

  if (error || !cycle) throw new Error(`starting a cycle for goal ${input.goal.id}: ${error?.message}`);

  if (input.activities.length > 0) {
    const { error: activityError } = await admin.from('cycle_activities').insert(
      input.activities.map(a => ({
        cycle_id: cycle.id,
        goal_activity_id: a.goalActivityId,
        family_id: input.goal.familyId,
        times_per_week: a.timesPerWeek,
      })),
    );
    if (activityError) {
      await admin.from('goal_cycles').delete().eq('id', cycle.id);
      throw new Error(`saving activities for cycle of goal ${input.goal.id}: ${activityError.message}`);
    }
  }

  const created = await getCycle(cycle.id);
  if (!created) throw new Error(`cycle ${cycle.id} vanished after insert`);
  return created;
}

export async function getCycle(cycleId: string): Promise<GoalCycle | null> {
  const { data, error } = await serviceClient().from('goal_cycles').select(CYCLE_COLUMNS).eq('id', cycleId).maybeSingle();
  if (error) throw new Error(`fetching cycle ${cycleId}: ${error.message}`);
  return data ? cycleFromRow(data as CycleRowDb) : null;
}

/** The goal's most recent cycle, active or completed — the previous outcome a next cycle builds on. */
export async function getLatestCycle(goalId: string): Promise<GoalCycle | null> {
  const { data, error } = await serviceClient()
    .from('goal_cycles')
    .select(CYCLE_COLUMNS)
    .eq('goal_id', goalId)
    .order('cycle_no', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw new Error(`fetching latest cycle for goal ${goalId}: ${error.message}`);
  return data ? cycleFromRow(data as CycleRowDb) : null;
}

/** The child's running cycles, one per goal at most — what Today and the schedule are built from. */
export async function getActiveCycles(childId: string): Promise<GoalCycle[]> {
  const { data, error } = await serviceClient()
    .from('goal_cycles')
    .select(CYCLE_COLUMNS)
    .eq('child_id', childId)
    .eq('status', 'active')
    .order('start_date');

  if (error) throw new Error(`fetching active cycles for child ${childId}: ${error.message}`);
  return ((data ?? []) as CycleRowDb[]).map(cycleFromRow);
}

/** Active cycles, across every child, whose last day is before `today` — the cycle-end job's work list (spec 09, flow 4). */
export async function getCyclesEndedBefore(today: string): Promise<GoalCycle[]> {
  const { data, error } = await serviceClient()
    .from('goal_cycles')
    .select(CYCLE_COLUMNS)
    .eq('status', 'active')
    .lt('end_date', today);

  if (error) throw new Error(`fetching cycles ended before ${today}: ${error.message}`);
  return ((data ?? []) as CycleRowDb[]).map(cycleFromRow);
}

/** Active cycles, across every child, whose last day is `today` and whose checkpoint hasn't been asked — the cycle-end job's "ask" list (migration 0029). */
export async function getCyclesEndingOn(today: string): Promise<GoalCycle[]> {
  const { data, error } = await serviceClient()
    .from('goal_cycles')
    .select(CYCLE_COLUMNS)
    .eq('status', 'active')
    .eq('end_date', today)
    .is('checkpoint_asked_at', null);

  if (error) throw new Error(`fetching cycles ending on ${today}: ${error.message}`);
  return ((data ?? []) as CycleRowDb[]).map(cycleFromRow);
}

/**
 * Claims asking a cycle's checkpoint: sets checkpoint_asked_at only if it's
 * still unset. Returns false if another run got there first, so the question
 * is posted once even if the job runs twice.
 */
export async function markCheckpointAsked(cycleId: string): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('goal_cycles')
    .update({ checkpoint_asked_at: new Date().toISOString() })
    .eq('id', cycleId)
    .is('checkpoint_asked_at', null)
    .select('id');

  if (error) throw new Error(`marking checkpoint asked for cycle ${cycleId}: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Saves the parent's checkpoint answer on one of this child's cycles. On a
 * cycle that has already closed it's copied into `outcome` too, so a late
 * answer still reaches the cycle after next. Returns the cycle, or null if
 * it isn't this child's.
 */
export async function saveCheckpointAnswer(childId: string, cycleId: string, answer: CheckpointAnswer): Promise<GoalCycle | null> {
  const cycle = await getCycle(cycleId);
  if (!cycle || cycle.childId !== childId) return null;

  const patch: Record<string, unknown> = { checkpoint_answer: answer };
  if (cycle.outcome) patch.outcome = { ...cycle.outcome, checkpointAnswer: CHECKPOINT_ANSWER_LABEL[answer] };
  const { error } = await serviceClient().from('goal_cycles').update(patch).eq('id', cycleId);
  if (error) throw new Error(`saving checkpoint answer for cycle ${cycleId}: ${error.message}`);
  return { ...cycle, checkpointAnswer: answer };
}

/** The done / skipped / to-do status of every scheduled day in a cycle — what its outcome is counted from. */
export async function getCycleDays(cycleId: string): Promise<Array<{ goalActivityId: string; status: 'todo' | 'done' | 'skipped' }>> {
  const { data, error } = await serviceClient()
    .from('plan_activity_days')
    .select('goal_activity_id, status')
    .eq('cycle_id', cycleId);

  if (error) throw new Error(`fetching scheduled days for cycle ${cycleId}: ${error.message}`);
  return (data ?? []).map(r => ({ goalActivityId: r.goal_activity_id as string, status: r.status as 'todo' | 'done' | 'skipped' }));
}

/** Replaces a running cycle's activities — used when one is removed and the cycle is refilled (goal-schedule.ts). */
export async function setCycleActivities(cycle: Pick<GoalCycle, 'id' | 'familyId'>, activities: CycleActivity[]): Promise<void> {
  const admin = serviceClient();
  const { error: clearError } = await admin.from('cycle_activities').delete().eq('cycle_id', cycle.id);
  if (clearError) throw new Error(`clearing activities of cycle ${cycle.id}: ${clearError.message}`);
  if (activities.length === 0) return;
  const { error } = await admin.from('cycle_activities').insert(
    activities.map(a => ({ cycle_id: cycle.id, goal_activity_id: a.goalActivityId, family_id: cycle.familyId, times_per_week: a.timesPerWeek })),
  );
  if (error) throw new Error(`saving activities of cycle ${cycle.id}: ${error.message}`);
}

/** Closes a cycle with what happened in it. Only an active cycle is touched, so a repeat call is a no-op. */
export async function completeCycle(cycleId: string, outcome: CycleOutcome): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('goal_cycles')
    .update({ status: 'completed', outcome, completed_at: new Date().toISOString() })
    .eq('id', cycleId)
    .eq('status', 'active')
    .select('id');

  if (error) throw new Error(`completing cycle ${cycleId}: ${error.message}`);
  return (data ?? []).length > 0;
}
