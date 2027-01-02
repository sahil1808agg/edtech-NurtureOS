import { renderPromptTemplate } from './load-template.js';
import type { ChildProfile } from '../db/children.js';

/**
 * The profile agent — lets a parent update the child's name, date of birth,
 * grade/class, curriculum board, or home location from chat, via the single
 * update_child_profile tool (src/server/chat/tools.ts, dispatch.ts). Grounded
 * on the child's current profile (not the shared ChildContext, which only
 * carries findings/plan) so it can state current values and confirm exactly
 * what changed.
 *
 * Knows only this conversation's child: questions about the family's other
 * children are answered by the orchestrator from the product facts (switch
 * child / home page), never from a roster. Also gets aboutChild (today's
 * date and the child's age) so it can work out a date of birth.
 *
 * Wording lives in templates/chat-profile-agent.md, not here — open that
 * file to review or edit what's actually sent to the model. See
 * docs/specs/08-orchestrator-chat.md.
 */

function formatCurrentProfile(profile: ChildProfile): string {
  const lines = [
    `Name: ${profile.firstName}`,
    `Date of birth: ${profile.dob}`,
    `Grade/class: ${profile.grade}`,
    `Board: ${profile.board ?? '(not set)'}`,
    `Location: ${profile.address ?? '(not set)'}`,
  ];
  return lines.join('\n');
}

export function buildProfileAgentSystemPrompt(
  childName: string,
  /** Today's date and the child's age, grade and board, in one sentence (ChildContext.aboutChild). */
  aboutChild: string,
  profile: ChildProfile,
): string {
  return renderPromptTemplate('chat-profile-agent', {
    childName,
    currentProfile: formatCurrentProfile(profile),
    aboutChild,
  });
}
