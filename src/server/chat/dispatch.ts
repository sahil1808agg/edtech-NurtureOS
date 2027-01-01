import { serviceClient } from '../../lib/db/clients.js';
import {
  TOOL_SCHEMAS,
  type ToolName,
  EditFindingStatementArgs,
  ExcludeFindingArgs,
  RestoreFindingArgs,
  EditPlanActivityArgs,
  UpdateFamilyInterestsArgs,
  RequestReportReanalysisArgs,
  FindNearbyResourcesArgs,
  UpdateChildProfileArgs,
  AddGoalArgs,
  DropGoalArgs,
} from './tools.js';
import { getFindingForEdit, updateFinding } from '../db/findings.js';
import {
  getPlanActivityForEdit,
  updatePlanActivity,
  getChild,
  ageMonthsFromDob,
  getParentWeeklyMinutes,
  getTargetFindings,
  setFamilyInterests,
} from '../db/plans.js';
import { getChildProfile, updateChildProfile as saveChildProfile } from '../db/children.js';
import { enqueue } from '../queue/enqueue.js';
import { requestGoalsGeneration } from '../pipeline/request-goals-generation.js';
import { requestCyclesStart } from '../pipeline/request-cycles-start.js';
import { childHasGoals, getGoals, getActiveCycles, updateGoal, completeCycle } from '../db/goals.js';
import { rescheduleGoals } from '../db/goal-schedule.js';
import { weeklyCapacity } from '../goals/capacity.js';
import { fitNewGoals } from '../goals/goal-changes.js';
import type { FindingArea } from '../../lib/finding-areas.js';
import { searchNearbyPlaces, geocodeAddress } from '../places/google-places.js';
import type { PlanGenerateJobData, PlanGenerateAudit } from '../queue/jobs/plan-generate.js';

/**
 * Executes one tool call an agent made, auditing it, and never trusting the
 * model's arguments without re-validating and re-checking ownership. Called
 * both from each agent's own tool loop (src/server/chat/orchestrator-dispatch.ts)
 * and, for request_report_reanalysis, directly by the deterministic
 * "not there yet" check (src/server/chat/report-status.ts). See
 * docs/engineering/engineering-doc.md §3/§7, docs/specs/03-direct-apply-tools.md
 * and docs/specs/08-orchestrator-chat.md.
 */

export interface ToolDispatchContext {
  familyId: string;
  childId: string;
  conversationId: string;
  messageId: string;
  actorProfileId: string;
  /** Which agent made this call — prefixes the audit_log action, e.g. "report_agent.edit_finding_statement". */
  agentName: 'report_agent' | 'planning_agent' | 'profile_agent';
  /** The chat turn's correlation id — carried onto any model call a tool makes (e.g. the plan.generate job regenerate_plan queues) so it groups with the turn that triggered it. See migration 0014. */
  requestId?: string;
}

export interface ToolDispatchResult {
  ok: boolean;
  /** Short human-readable description, relayed to the model so it can describe the change in its reply. */
  summary: string;
  before?: unknown;
  after?: unknown;
  error?: { code: string; message: string };
}

async function writeAudit(ctx: ToolDispatchContext, action: ToolName, entity: string, entityId: string | null, before: unknown, after: unknown) {
  await serviceClient().from('audit_log').insert({
    actor: ctx.actorProfileId,
    action: `${ctx.agentName}.${action}`,
    entity,
    entity_id: entityId,
    payload: { before, after, conversationId: ctx.conversationId, messageId: ctx.messageId },
  });
}

export async function dispatchTool(name: string, rawArgs: unknown, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  if (!(name in TOOL_SCHEMAS)) {
    return { ok: false, summary: '', error: { code: 'UNKNOWN_TOOL', message: `no such tool: ${name}` } };
  }

  const parsed = TOOL_SCHEMAS[name as ToolName].safeParse(rawArgs);
  if (!parsed.success) {
    return { ok: false, summary: '', error: { code: 'INVALID_ARGS', message: parsed.error.message } };
  }

  switch (name as ToolName) {
    case 'edit_finding_statement':
      return editFindingStatement(parsed.data as ReturnType<(typeof EditFindingStatementArgs)['parse']>, ctx);
    case 'exclude_finding':
      return setFindingExcluded(parsed.data as ReturnType<(typeof ExcludeFindingArgs)['parse']>, true, ctx);
    case 'restore_finding':
      return setFindingExcluded(parsed.data as ReturnType<(typeof RestoreFindingArgs)['parse']>, false, ctx);
    case 'edit_plan_activity':
      return editPlanActivity(parsed.data as ReturnType<(typeof EditPlanActivityArgs)['parse']>, ctx);
    case 'request_report_reanalysis':
      return requestReportReanalysis(parsed.data as ReturnType<(typeof RequestReportReanalysisArgs)['parse']>, ctx);
    case 'regenerate_plan':
      return regeneratePlan(ctx);
    case 'add_goal':
      return addGoal(parsed.data as ReturnType<(typeof AddGoalArgs)['parse']>, ctx);
    case 'drop_goal':
      return dropGoal(parsed.data as ReturnType<(typeof DropGoalArgs)['parse']>, ctx);
    case 'build_plan':
      return buildPlan(ctx);
    case 'update_family_interests':
      return updateFamilyInterests(parsed.data as ReturnType<(typeof UpdateFamilyInterestsArgs)['parse']>, ctx);
    case 'find_nearby_resources':
      return findNearbyResources(parsed.data as ReturnType<(typeof FindNearbyResourcesArgs)['parse']>, ctx);
    case 'update_child_profile':
      return updateChildProfile(parsed.data as ReturnType<(typeof UpdateChildProfileArgs)['parse']>, ctx);
  }
}

/**
 * Queues the plan rather than building it inline. The plan call plus the
 * schedule call run minutes end to end (plan alone observed at 128–227s),
 * and inline they held the whole chat turn — input locked, nothing shown —
 * until both finished. The plan.generate worker runs the same sequence
 * (generate → schedule → approve directly, no review gate) and posts the
 * plan summary into this conversation when done, or a failure message; the
 * chat's realtime subscription shows either without a refresh. The audit row
 * is written by the worker once the plan exists, so it still carries the
 * planId — `audit` below is what it needs to attribute it to this turn.
 */
async function regeneratePlan(ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  // A child on goals has no old-style plan to regenerate — it's hidden
  // everywhere (docs/specs/09-goals-and-cycles.md).
  if (await childHasGoals(ctx.childId)) {
    return {
      ok: false,
      summary: '',
      error: { code: 'ON_GOALS', message: 'this child is on long-term goals — use add_goal or drop_goal to change the goals, or build_plan to plan the next few weeks for them' },
    };
  }

  const targetFindings = await getTargetFindings(ctx.childId);
  if (targetFindings.length === 0) {
    return { ok: false, summary: '', error: { code: 'NOTHING_TO_PLAN', message: "there's nothing to plan from yet — no published findings" } };
  }

  const audit: PlanGenerateAudit = {
    actorProfileId: ctx.actorProfileId,
    action: `${ctx.agentName}.regenerate_plan`,
    conversationId: ctx.conversationId,
    messageId: ctx.messageId,
  };

  // Same singleton key as requestPlanRegeneration(), so a chat request and a
  // button/email request for the same child collapse into one job.
  const jobId = await enqueue(
    'plan.generate',
    { childId: ctx.childId, requestId: ctx.requestId, audit } satisfies PlanGenerateJobData,
    { singletonKey: `plan:${ctx.childId}` },
  );

  if (!jobId) {
    return {
      ok: true,
      summary: 'A new plan is already being built for this child. It will be posted in this chat when ready — do not describe any activities now.',
    };
  }

  // A fresh attempt is under way, so the last failure is no longer the news;
  // the job sets it again if this attempt fails too.
  await serviceClient().from('children').update({ plan_error: null, plan_error_at: null }).eq('id', ctx.childId);

  return {
    ok: true,
    summary:
      'Started building a new two-week plan in the background. It usually takes a minute or two, and the plan will be posted in this chat automatically when ready. The plan does not exist yet — do not describe or list any activities; just tell the parent it is on its way.',
    after: { jobId },
  };
}

/**
 * Adds one goal the parent asked for, in their words
 * (docs/specs/13-chosen-goals-only.md). Checked here, before anything is
 * queued: not a goal the child already has, and room in the week alongside
 * the current goals — existing goals are never pushed out, so when there's
 * no room the agent asks the parent which to drop. goals.generate then plans
 * it and posts the result in this chat.
 */
async function addGoal(args: { title: string; area?: FindingArea }, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const title = args.title.trim();
  const goals = await getGoals(ctx.childId, { statuses: ['active'] });
  const list = goals.map(g => `[${g.id}] ${g.title}`).join('; ');

  if (goals.some(g => g.title.trim().toLowerCase() === title.toLowerCase())) {
    return { ok: false, summary: '', error: { code: 'ALREADY_A_GOAL', message: `the child already has the goal "${title}"` } };
  }

  const child = await getChild(ctx.childId);
  const capacity = weeklyCapacity(ageMonthsFromDob(child.dob), await getParentWeeklyMinutes(child.familyId));
  // An unknown area is checked at the strictest minimum dose, so a goal
  // that's let through here also fits once the model picks its area.
  const { fits } = fitNewGoals([{ area: args.area ?? 'reading_writing' }], goals, capacity);
  if (fits.length === 0) {
    return {
      ok: false,
      summary: '',
      error: {
        code: 'NO_ROOM',
        message: `no room in the week for another goal alongside the current ones (${list}). Ask the parent which one to drop; once they say, call drop_goal and then add_goal again.`,
      },
    };
  }

  const result = await requestGoalsGeneration(ctx.childId, { chosenGoals: [{ title, area: args.area ?? null, suggestionId: null }] });
  if (!result.ok) return { ok: false, summary: '', error: { code: 'NOT_STARTED', message: result.error } };

  await writeAudit(ctx, 'add_goal', 'child', ctx.childId, null, { title, area: args.area ?? null });
  return {
    ok: true,
    summary: `Started adding the goal "${title}" in the background. It is planned and posted in this chat by itself in a minute or two — do not describe its activities now; tell the parent it's on its way.`,
  };
}

/**
 * Drops one of the child's goals: it's retired, its running cycle is closed,
 * and the schedule is rebuilt without it — the same as a goal retired
 * before spec 13, but only ever because the parent said so. No model call.
 */
async function dropGoal(args: { goalId: string }, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const goals = await getGoals(ctx.childId, { statuses: ['active'] });
  const goal = goals.find(g => g.id === args.goalId);
  if (!goal) {
    return { ok: false, summary: '', error: { code: 'NOT_FOUND', message: "that isn't one of this child's current goals — check the ids in Current plan" } };
  }

  await updateGoal(goal.id, { status: 'retired' });
  const cycle = (await getActiveCycles(ctx.childId)).find(c => c.goalId === goal.id);
  if (cycle) {
    await completeCycle(cycle.id, { activities: [], removedActivityIds: [], parentNotes: 'Goal dropped', checkpointAnswer: null });
    await rescheduleGoals(ctx.childId);
  }

  await writeAudit(ctx, 'drop_goal', 'child_goal', goal.id, { title: goal.title, status: 'active' }, { status: 'retired' });
  const left = goals.length - 1;
  return {
    ok: true,
    summary: `Dropped the goal "${goal.title}"${cycle ? ' and stopped its plan' : ''}. ${left === 0 ? 'The child has no goals now.' : `${left} goal${left === 1 ? '' : 's'} left.`}`,
  };
}

/** Builds the plan (a cycle per active goal without one) in the background — cycles.start, spec 09 flow 2. */
async function buildPlan(ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const result = await requestCyclesStart(ctx.childId);
  if (!result.ok) return { ok: false, summary: '', error: { code: 'NOT_STARTED', message: result.error } };

  await writeAudit(ctx, 'build_plan', 'child', ctx.childId, null, { requested: true });
  return {
    ok: true,
    summary: 'Started building the plan for the goals being worked on now. It is posted in this chat by itself shortly — do not describe any activities now; tell the parent it is on its way.',
  };
}

/**
 * Replaces the family's standing interests with the full consolidated list
 * the model sent, so getFamilyConstraints() surfaces it into every future
 * plan regeneration — not just the one right after they said it. See docs
 * on setFamilyInterests() in db/plans.ts for why consolidation happens in
 * the model's own judgment rather than here.
 */
async function updateFamilyInterests(args: { interests: string[] }, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const after = { interests: await setFamilyInterests(ctx.familyId, args.interests) };

  await writeAudit(ctx, 'update_family_interests', 'family_constraints', ctx.familyId, null, after);
  return { ok: true, summary: `Noted — I'll keep these in mind for future plans: ${after.interests.join(', ')}.`, after };
}

async function editFindingStatement(args: { findingId: string; newStatement: string }, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const finding = await getFindingForEdit(args.findingId);
  if (!finding || finding.familyId !== ctx.familyId) {
    return { ok: false, summary: '', error: { code: 'NOT_FOUND', message: "couldn't find that finding" } };
  }

  const before = { statement: finding.statement, excluded: finding.excluded };
  await updateFinding({
    findingId: finding.id,
    editedBy: ctx.actorProfileId,
    statement: args.newStatement,
    preserveOriginalAs: !finding.originalStatement ? finding.statement : undefined,
  });
  const after = { statement: args.newStatement, excluded: finding.excluded };

  await writeAudit(ctx, 'edit_finding_statement', 'finding', finding.id, before, after);
  return { ok: true, summary: `Reworded a finding to: "${args.newStatement}"`, before, after };
}

async function setFindingExcluded(args: { findingId: string }, excluded: boolean, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const finding = await getFindingForEdit(args.findingId);
  if (!finding || finding.familyId !== ctx.familyId) {
    return { ok: false, summary: '', error: { code: 'NOT_FOUND', message: "couldn't find that finding" } };
  }

  const before = { excluded: finding.excluded };
  await updateFinding({ findingId: finding.id, editedBy: ctx.actorProfileId, excluded });
  const after = { excluded };

  await writeAudit(ctx, excluded ? 'exclude_finding' : 'restore_finding', 'finding', finding.id, before, after);
  return { ok: true, summary: excluded ? 'Dropped that finding from the active set.' : 'Restored that finding.', before, after };
}

async function editPlanActivity(
  args: { activityId: string; title?: string; instructions?: string; declined?: boolean; completed?: boolean },
  ctx: ToolDispatchContext,
): Promise<ToolDispatchResult> {
  const activity = await getPlanActivityForEdit(args.activityId);
  if (!activity || activity.familyId !== ctx.familyId) {
    return { ok: false, summary: '', error: { code: 'NOT_FOUND', message: "couldn't find that activity" } };
  }

  const before = { title: activity.title, instructions: activity.instructions, declined: activity.declined, completed: activity.completed };
  await updatePlanActivity({
    activityId: activity.id,
    title: args.title,
    instructions: args.instructions,
    declined: args.declined,
    completed: args.completed,
  });
  const after = {
    title: args.title ?? activity.title,
    instructions: args.instructions ?? activity.instructions,
    declined: args.declined ?? activity.declined,
    completed: args.completed ?? activity.completed,
  };

  await writeAudit(ctx, 'edit_plan_activity', 'plan', activity.id, before, after);
  return { ok: true, summary: `Updated the activity "${after.title}".`, before, after };
}

async function requestReportReanalysis(args: { reportId: string }, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const { data: report } = await serviceClient().from('reports').select('id, family_id').eq('id', args.reportId).maybeSingle();
  if (!report || report.family_id !== ctx.familyId) {
    return { ok: false, summary: '', error: { code: 'NOT_FOUND', message: "couldn't find that report" } };
  }

  await enqueue('report.analyse', { reportId: args.reportId });
  await writeAudit(ctx, 'request_report_reanalysis', 'report', args.reportId, null, { requested: true });
  return { ok: true, summary: "I've asked for that report to be looked at again — I'll let you know what comes up." };
}

/**
 * Read-only — no DB write, so no audit entry (writeAudit assumes a
 * before/after state change). A Places API error (quota, network, bad key)
 * must not fail the whole turn, so this always resolves `ok: true` with an
 * honest fallback the agent can relay, rather than surfacing an error the
 * caller would prefix with "Error:". See docs/specs/08-orchestrator-chat.md.
 */
async function findNearbyResources(args: { query: string }, ctx: ToolDispatchContext): Promise<ToolDispatchResult> {
  const child = await getChild(ctx.childId);
  const geo = child.lat != null && child.lng != null ? { lat: child.lat, lng: child.lng } : null;
  const cityPincode = [child.city, child.pincode].filter(Boolean).join(' ') || null;
  if (!geo && !cityPincode) {
    return { ok: true, summary: "There's no location on file for this child, so nearby options aren't available right now — home activities still work." };
  }

  try {
    const places = (await searchNearbyPlaces(args.query, geo, cityPincode)).slice(0, 3);
    if (places.length === 0) {
      return { ok: true, summary: `Didn't find any "${args.query}" nearby.` };
    }
    const lines = places.map(p => {
      const details = [p.rating ? `${p.rating}★` : null, p.distanceKm != null ? `${p.distanceKm.toFixed(1)} km` : null]
        .filter(Boolean)
        .join(', ');
      return `- ${p.name}${details ? ` (${details})` : ''} — ${p.address}${p.googleMapsUrl ? ` (${p.googleMapsUrl})` : ''}`;
    });
    return { ok: true, summary: `Found a few nearby options:\n${lines.join('\n')}` };
  } catch {
    return { ok: true, summary: "Couldn't look up nearby places right now — falling back to a home activity instead." };
  }
}

/**
 * `args.location` is free text the parent typed in chat, not a pre-resolved
 * placeId (unlike EditLocation.tsx's picker) — it has to be geocoded before
 * it's trustworthy enough to write, since find_nearby_resources and
 * resolve-local-activities.ts both depend on lat/lng being real. Unlike
 * findNearbyResources (read-only, always returns ok:true with a graceful
 * fallback), a geocoding failure here must not silently write nothing while
 * claiming success — the parent asked for a change, so a bad address comes
 * back as an explicit error the agent can ask them to clarify.
 */
async function updateChildProfile(
  args: { firstName?: string; dob?: string; grade?: string; board?: string; location?: string },
  ctx: ToolDispatchContext,
): Promise<ToolDispatchResult> {
  if (args.dob && new Date(args.dob) > new Date()) {
    return { ok: false, summary: '', error: { code: 'INVALID_DOB', message: 'that date of birth is in the future' } };
  }

  const before = await getChildProfile(ctx.childId);

  let location: { address: string; lat: number; lng: number; placeId: string } | null = null;
  if (args.location) {
    try {
      location = await geocodeAddress(args.location);
    } catch {
      return { ok: false, summary: '', error: { code: 'PLACES_ERROR', message: "couldn't look up that location right now" } };
    }
    if (!location) {
      return { ok: false, summary: '', error: { code: 'LOCATION_NOT_FOUND', message: `couldn't find "${args.location}" — try a more specific address or area` } };
    }
  }

  await saveChildProfile(ctx.childId, {
    firstName: args.firstName,
    dob: args.dob,
    grade: args.grade,
    board: args.board,
    ...(location && { address: location.address, lat: location.lat, lng: location.lng, placeId: location.placeId }),
  });

  const after = {
    firstName: args.firstName ?? before.firstName,
    dob: args.dob ?? before.dob,
    grade: args.grade ?? before.grade,
    board: args.board ?? before.board,
    address: location?.address ?? before.address,
  };

  const changes: string[] = [];
  if (args.firstName) changes.push(`name to ${after.firstName}`);
  if (args.dob) changes.push(`date of birth to ${after.dob}`);
  if (args.grade) changes.push(`grade to ${after.grade}`);
  if (args.board) changes.push(`board to ${after.board}`);
  if (location) changes.push(`location to ${location.address}`);

  await writeAudit(ctx, 'update_child_profile', 'child', ctx.childId, before, after);
  return { ok: true, summary: `Updated ${changes.join(', ')}.`, before, after };
}

