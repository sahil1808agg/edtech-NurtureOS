import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { ToolDefinitionForModel } from '../llm/types.js';
import { FINDING_AREAS } from '../../lib/finding-areas.js';

/**
 * The chat model's allowlisted write access — never raw SQL, never an
 * unscoped DB client. Each tool is dispatched to an existing, validated
 * db/*.ts function by src/server/chat/dispatch.ts. These are the
 * direct-apply tools; an orchestrator turn hands a narrower subset of them
 * to whichever agent it calls (see REPORT_AGENT_TOOLS/PLANNING_AGENT_TOOLS
 * below and src/server/chat/orchestrator-dispatch.ts). See
 * docs/engineering/engineering-doc.md §3, docs/specs/03-direct-apply-tools.md
 * and docs/specs/08-orchestrator-chat.md.
 */

export const EditFindingStatementArgs = z.object({
  findingId: z.string().uuid(),
  newStatement: z.string().min(1).max(500),
});

export const ExcludeFindingArgs = z.object({ findingId: z.string().uuid() });
export const RestoreFindingArgs = z.object({ findingId: z.string().uuid() });

export const EditPlanActivityArgs = z
  .object({
    activityId: z.string().uuid(),
    title: z.string().min(1).max(200).optional(),
    instructions: z.string().min(1).max(2000).optional(),
    declined: z.boolean().optional(),
    completed: z.boolean().optional(),
  })
  .refine(a => a.title !== undefined || a.instructions !== undefined || a.declined !== undefined || a.completed !== undefined, {
    message: 'at least one field to change',
  });

// No childId field: the model is never told the child's internal id (only
// its name, via ChildContext), so asking it to supply one as an argument
// just invites a hallucinated placeholder — this tool always targets
// ToolDispatchContext.childId, the conversation's own child, instead.
export const RegeneratePlanArgs = z.object({});
// Takes the full consolidated list, not a single new entry to append — see
// setFamilyInterests() in db/plans.ts for why consolidation has to happen
// here, in the model's own judgment, rather than via string matching.
export const UpdateFamilyInterestsArgs = z.object({
  interests: z.array(z.string().min(1).max(200)).min(1).max(20),
});
export const RequestReportReanalysisArgs = z.object({ reportId: z.string().uuid() });
// The parent's request in their own words — passed to the goals model as-is
// (docs/specs/09-goals-and-cycles.md, flow 5). No childId, same as RegeneratePlanArgs.
// Goals come only from the parent (docs/specs/13-chosen-goals-only.md): add_goal
// adds the goal in their words, drop_goal retires one. Same title limit as goal setup.
export const AddGoalArgs = z.object({ title: z.string().min(1).max(120), area: z.enum(FINDING_AREAS).optional() });
export const DropGoalArgs = z.object({ goalId: z.string().uuid() });
export const BuildPlanArgs = z.object({});
export const FindNearbyResourcesArgs = z.object({
  query: z.string().min(1).max(200),
});

// No childId field, same reasoning as RegeneratePlanArgs — this always
// targets ToolDispatchContext.childId, the conversation's own child.
// `location` is free text (e.g. "we moved to Bandra West, Mumbai"), resolved
// server-side against Google Places (see dispatch.ts) rather than asking the
// model for lat/lng, which it cannot know.
export const UpdateChildProfileArgs = z
  .object({
    firstName: z.string().min(1).max(100).optional(),
    dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dob must be YYYY-MM-DD').optional(),
    grade: z.string().min(1).max(50).optional(),
    board: z.enum(['IB', 'CBSE', 'CAIE', 'CISCE', 'STATE']).optional(),
    location: z.string().min(2).max(300).optional(),
  })
  .refine(a => Object.values(a).some(v => v !== undefined), { message: 'at least one field to change' });

export const TOOL_SCHEMAS = {
  edit_finding_statement: EditFindingStatementArgs,
  exclude_finding: ExcludeFindingArgs,
  restore_finding: RestoreFindingArgs,
  edit_plan_activity: EditPlanActivityArgs,
  regenerate_plan: RegeneratePlanArgs,
  update_family_interests: UpdateFamilyInterestsArgs,
  request_report_reanalysis: RequestReportReanalysisArgs,
  add_goal: AddGoalArgs,
  drop_goal: DropGoalArgs,
  build_plan: BuildPlanArgs,
  find_nearby_resources: FindNearbyResourcesArgs,
  update_child_profile: UpdateChildProfileArgs,
} as const;

export type ToolName = keyof typeof TOOL_SCHEMAS;

const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  edit_finding_statement: "Reword a finding's statement. The model's original wording is preserved.",
  exclude_finding: 'Drop a finding from the active set; it stops being used for plans.',
  restore_finding: 'Bring a previously excluded finding back into the active set.',
  edit_plan_activity: "Change an activity's title/instructions, or mark it declined or completed.",
  regenerate_plan: "Re-run plan generation for the child's current active findings. Only when the parent explicitly asks for a new or updated plan — never just because a preference was saved.",
  update_family_interests:
    "Replace the family's saved standing preferences with the FULL consolidated list — not just the newest one. Merge any preference that overlaps with an existing one into a single clean entry instead of listing near-duplicates side by side, carry forward every other preference that should still hold, and drop any the parent has since contradicted. Persists across every future plan regeneration. Does not rebuild the plan — only call regenerate_plan as well if the parent explicitly asked for an updated plan.",
  request_report_reanalysis: 'Re-run finding analysis for a report. Queues the work; does not block the reply.',
  add_goal:
    "Add one long-term goal the parent asked for, in their own words as the title (e.g. \"Swim confidently\", \"Get ready for the Maths Olympiad next year\"). Pass area only if it is obvious. The goal is added exactly as given and planned in the background; the result is posted in this chat. Refused if the child already has that goal, or if there is no room in the week — then ask the parent which goal to drop first.",
  drop_goal:
    "Drop (retire) one of the child's current long-term goals, by its id from Current plan. Its running plan stops and the schedule is rebuilt without it. Only when the parent asked to drop that goal, or agreed to drop it to make room.",
  build_plan:
    "Build the short-term plan (the next few weeks of activities) for the long-term goals being worked on now that don't have one yet. Only when the parent explicitly asks for a plan. Runs in the background; the plan is posted in this chat.",
  find_nearby_resources:
    "Look up real nearby places/classes/activities (e.g. swimming classes, library storytime) near the child's home, via Google Places. Falls back gracefully if there's no location on file or the lookup fails.",
  update_child_profile:
    "Update THIS conversation's child's first name, date of birth, grade/class, curriculum board, and/or home location. Pass only the fields that changed. `location` is free text (e.g. an address, area, or landmark) — it's resolved to a real place server-side, not something you need to geocode yourself. There is no way to target any other child with this tool — it always applies to the child whose conversation this is.",
};

function toolDefinitionsFor(names: readonly ToolName[]): ToolDefinitionForModel[] {
  return names.map(name => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    parameters: zodToJsonSchema(TOOL_SCHEMAS[name]),
  }));
}

/** JSON-schema form of every direct-apply tool — kept for completeness; agents use the narrower lists below. */
export const TOOL_DEFINITIONS_FOR_MODEL: ToolDefinitionForModel[] = toolDefinitionsFor(Object.keys(TOOL_SCHEMAS) as ToolName[]);

// ---------- Per-agent tool lists (docs/specs/08-orchestrator-chat.md) ----------

export const REPORT_AGENT_TOOLS: readonly ToolName[] = [
  'edit_finding_statement',
  'exclude_finding',
  'restore_finding',
  'request_report_reanalysis',
];

export const PLANNING_AGENT_TOOLS: readonly ToolName[] = [
  'edit_plan_activity',
  'regenerate_plan',
  'update_family_interests',
  'add_goal',
  'drop_goal',
  'build_plan',
  'find_nearby_resources',
];

export const PROFILE_AGENT_TOOLS: readonly ToolName[] = ['update_child_profile'];

export const REPORT_AGENT_TOOL_DEFINITIONS_FOR_MODEL: ToolDefinitionForModel[] = toolDefinitionsFor(REPORT_AGENT_TOOLS);
export const PLANNING_AGENT_TOOL_DEFINITIONS_FOR_MODEL: ToolDefinitionForModel[] = toolDefinitionsFor(PLANNING_AGENT_TOOLS);
export const PROFILE_AGENT_TOOL_DEFINITIONS_FOR_MODEL: ToolDefinitionForModel[] = toolDefinitionsFor(PROFILE_AGENT_TOOLS);

// ---------- Orchestrator's own tools: the three agents it can hand a turn to ----------
//
// Each agent tool takes just the parent's intent in its own words — the agent
// gets the same ChildContext (findings/plan summary) already loaded once per
// turn, threaded in by orchestrator-dispatch.ts, not reloaded per agent call.

export const AgentCallArgs = z.object({
  question: z.string().min(1).max(2000),
});

export const AGENT_NAMES = ['report_analysis_agent', 'planning_agent', 'profile_agent', 'generic_agent'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

const AGENT_DESCRIPTIONS: Record<AgentName, string> = {
  report_analysis_agent:
    "Hand off to the report-analysis agent for anything about the child's reports or findings — strengths, gaps, opportunities, or editing/excluding a finding.",
  planning_agent:
    "Hand off to the planning agent for anything about the child's home-activity plan, or for nearby activities/classes/resources.",
  profile_agent:
    "Hand off to the profile agent to change this child's name, date of birth, grade/class, curriculum board, or home location, or to ask who the family's children are / another child's details. It cannot add a child or edit any child other than this conversation's.",
  generic_agent: "Hand off to the generic agent for ordinary parenting/education advice not tied to this child's specific data.",
};

export const AGENT_TOOL_DEFINITIONS_FOR_MODEL: ToolDefinitionForModel[] = AGENT_NAMES.map(name => ({
  name,
  description: AGENT_DESCRIPTIONS[name],
  parameters: zodToJsonSchema(AgentCallArgs),
}));
