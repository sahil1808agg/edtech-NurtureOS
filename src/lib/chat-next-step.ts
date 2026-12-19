/**
 * What the parent can do next in chat, by where they are in the journey —
 * the message box's placeholder and the tap-to-fill examples shown when a
 * session opens empty. Kept free of server imports: the chat page works out
 * the step, and ChatThread follows it live as job messages carry the next
 * step (toolResults.nextStep).
 */

export type ChatNextStep = 'set_goals' | 'upload_report' | 'report_in_progress' | 'build_plan' | 'plan_ready';

export const CHAT_NEXT_STEPS: readonly ChatNextStep[] = ['set_goals', 'upload_report', 'report_in_progress', 'build_plan', 'plan_ready'];

export function isChatNextStep(value: unknown): value is ChatNextStep {
  return typeof value === 'string' && (CHAT_NEXT_STEPS as readonly string[]).includes(value);
}

/**
 * A tap-to-fill example: `text` fills the message box. `action` instead runs
 * a chat action (opens the report picker, builds the plan without a report).
 */
export type NextStepExample = { label: string; text?: string; action?: 'upload_report' | 'build_plan_anyway' };

export interface NextStepPrompt {
  placeholder: string;
  /** One line shown above the examples when the session is empty. */
  intro: string;
  examples: NextStepExample[];
}

/** Where the journey stands, from the child's data. */
export function chatNextStep(state: {
  hasGoals: boolean;
  hasReportFindings: boolean;
  reportInProgress: boolean;
  hasActivePlan: boolean;
}): ChatNextStep {
  if (!state.hasGoals) return 'set_goals';
  if (state.hasActivePlan) return 'plan_ready';
  if (state.reportInProgress) return 'report_in_progress';
  return state.hasReportFindings ? 'build_plan' : 'upload_report';
}

export function nextStepPrompt(step: ChatNextStep, firstName: string): NextStepPrompt {
  switch (step) {
    case 'set_goals':
      return {
        placeholder: `What would you like ${firstName} to excel at? e.g. maths, swimming, more confidence`,
        intro: `Tell me what you’d like ${firstName} to work on, and I’ll set long-term goals from it.`,
        examples: [
          { label: `I want ${firstName} to excel at maths`, text: `I want ${firstName} to excel at maths` },
          { label: `Help ${firstName} become more confident`, text: `Help ${firstName} become more confident` },
          { label: `Suggest goals for ${firstName}’s age`, text: `Suggest goals that suit ${firstName}’s age and class` },
        ],
      };
    case 'upload_report':
      return {
        placeholder: `Attach ${firstName}’s school report so the plan starts at the right level`,
        intro: `${firstName}’s goals are set. A school report lets the plan start at the right level.`,
        examples: [
          { label: 'Upload school report', action: 'upload_report' },
          { label: 'Build a plan without a report', action: 'build_plan_anyway' },
          { label: `What are ${firstName}’s goals?`, text: `What are ${firstName}’s goals?` },
        ],
      };
    case 'report_in_progress':
      return {
        placeholder: `Reading ${firstName}’s report — ask me anything meanwhile`,
        intro: `${firstName}’s report is being read — it takes a couple of minutes, and the results appear here.`,
        examples: [],
      };
    case 'build_plan':
      return {
        placeholder: 'Say “build a plan” to plan the next few weeks from the report',
        intro: `${firstName}’s goals and report are in — ready to plan the next few weeks.`,
        examples: [
          { label: 'Build a plan', text: 'Build a plan' },
          { label: 'What did the report say?', text: 'What did the report say?' },
        ],
      };
    case 'plan_ready':
      return {
        placeholder: 'Happy with the plan? Ask me to change an activity, or see today’s list on the Today tab',
        intro: `${firstName}’s plan is running — today’s activities are on the Today tab.`,
        examples: [
          { label: 'Make today’s activities shorter', text: 'Make today’s activities shorter' },
          { label: 'Swap an activity', text: 'Can we swap one of the activities for something else?' },
        ],
      };
  }
}
