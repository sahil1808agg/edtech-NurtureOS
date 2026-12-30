import { getSuggestions } from '../db/goal-suggestions.js';
import type { ChosenGoal } from '../queue/jobs/goals-generate.js';

/** Goal setup's limits — the web page and Slack's Choose goals form (docs/specs/12-slack-first.md §4). */
export const MAX_CHOSEN = 8;
export const MAX_TITLE = 120;

/**
 * Checks goal setup's picks: a ticked suggestion must be one on offer for
 * this child (its title and area come from the saved row, not the client);
 * a goal the parent wrote is free text with no area. Returns an error
 * message for anything else.
 */
export async function parseChosen(childId: string, raw: unknown[]): Promise<ChosenGoal[] | string> {
  if (raw.length === 0) return 'Pick at least one goal.';
  if (raw.length > MAX_CHOSEN) return `Pick at most ${MAX_CHOSEN} goals.`;

  const offered = new Map((await getSuggestions(childId)).map(s => [s.id, s]));
  const chosen: ChosenGoal[] = [];
  for (const item of raw) {
    const entry = item as { suggestionId?: unknown; title?: unknown };
    if (typeof entry?.suggestionId === 'string') {
      const s = offered.get(entry.suggestionId);
      if (!s) return 'That suggestion is no longer on offer — refresh the page.';
      chosen.push({ title: s.title, area: s.area, suggestionId: s.id });
    } else {
      const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
      if (!title || title.length > MAX_TITLE) return `Write each goal in up to ${MAX_TITLE} characters.`;
      chosen.push({ title, area: null, suggestionId: null });
    }
  }
  return chosen;
}
