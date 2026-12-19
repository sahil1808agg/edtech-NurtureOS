import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../lib/db/server';
import { requestGoalsGeneration } from '../../../../../server/pipeline/request-goals-generation';
import { getOrCreateConversation } from '../../../../../server/db/conversations';
import { appendMessage } from '../../../../../server/db/messages';
import { getSuggestions } from '../../../../../server/db/goal-suggestions';
import { placeholderMessage } from '../../../../../server/chat/background-jobs';
import type { ChosenGoal } from '../../../../../server/queue/jobs/goals-generate';

export const runtime = 'nodejs';

/**
 * The parent asks for long-term goals — from the "Set long-term goals"
 * button under the findings message in chat, or on the Report & plan tab.
 * Starts the goals.generate job directly (no chat model call); the goals
 * summary is posted into chat when it's ready. See
 * docs/specs/09-goals-and-cycles.md, flow 1.
 *
 * `fromChat: true` also records the tap in the thread — the parent's choice
 * as their own message plus a short acknowledgement — so the conversation
 * reads naturally and the button (shown only under the latest message)
 * goes away.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: childId } = await params;

  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: child } = await db
    .from('children')
    .select('id, family_id, first_name')
    .eq('id', childId)
    .eq('family_id', user.familyId)
    .maybeSingle();

  if (!child) return NextResponse.json({ error: 'Child not found' }, { status: 404 });

  const body = await request.json().catch(() => null);

  // Goal setup's "Set these goals" (docs/specs/10-goals-first.md): exactly
  // the goals the parent picked, first time only.
  if (Array.isArray(body?.chosen)) {
    const chosen = await parseChosen(childId, body.chosen);
    if (typeof chosen === 'string') return NextResponse.json({ error: chosen }, { status: 400 });
    const result = await requestGoalsGeneration(childId, { chosenGoals: chosen });
    if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
    return NextResponse.json({ status: 'queued' }, { status: 202 });
  }

  // A child who already has goals gets them updated from the latest
  // findings rather than refused — a new report's findings message (or an
  // older "Set long-term goals" button) lands here once goals exist.
  const result = await requestGoalsGeneration(childId, {
    allowUpdate: true,
    parentRequest: 'Update the goals to reflect the latest report.',
  });
  if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });

  if (body?.fromChat === true) {
    const updating = result.mode === 'update';
    const conversation = await getOrCreateConversation(childId, child.family_id);
    const userMessage = await appendMessage({
      conversationId: conversation.id,
      familyId: child.family_id,
      role: 'user',
      content: updating ? 'Update goals from this report' : 'Set long-term goals',
    });
    // The goals job replaces this placeholder with the goals themselves (chat/background-jobs.ts).
    const assistantMessage = await appendMessage({
      conversationId: conversation.id,
      familyId: child.family_id,
      role: 'assistant',
      ...placeholderMessage('goals', child.first_name),
    });
    // Returned so the thread shows them at once, without waiting on realtime.
    return NextResponse.json({ status: 'queued', userMessage, assistantMessage }, { status: 202 });
  }

  return NextResponse.json({ status: 'queued' }, { status: 202 });
}

const MAX_CHOSEN = 8;
const MAX_TITLE = 120;

/**
 * Checks goal setup's picks: a ticked suggestion must be one on offer for
 * this child (its title and area come from the saved row, not the client);
 * a goal the parent wrote is free text with no area. Returns an error
 * message for anything else.
 */
async function parseChosen(childId: string, raw: unknown[]): Promise<ChosenGoal[] | string> {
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
