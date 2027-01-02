import type { ChildContext } from './chat-orchestrator.js';
import { renderPromptTemplate } from './load-template.js';

/**
 * The planning agent: the child's goals and the plan built from them
 * (add_goal, drop_goal, build_plan, update_family_interests — dispatch.ts),
 * plus find_nearby_resources (Google Places, anchored on the child's
 * city/pincode) for nearby activities/classes.
 *
 * Wording lives in templates/chat-planning-agent.md, not here — open that
 * file to review or edit what's actually sent to the model. See
 * docs/specs/08-orchestrator-chat.md.
 */

export function buildPlanningAgentSystemPrompt(ctx: ChildContext): string {
  return renderPromptTemplate('chat-planning-agent', {
    childName: ctx.childName,
    // Today's date and the child's age. No findings: goals never come from the
    // report, and the report agent answers questions about it.
    aboutChild: ctx.aboutChild,
    currentPlanSummary: ctx.currentPlanSummary,
    standingPreferences: ctx.standingPreferences,
  });
}
