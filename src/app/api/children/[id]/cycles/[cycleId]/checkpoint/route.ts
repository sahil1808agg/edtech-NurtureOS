import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../../../../lib/db/server';
import { answerCheckpoint, type CheckpointAction } from '../../../../../../../server/chat/actions';

export const runtime = 'nodejs';

const ACTIONS: readonly CheckpointAction[] = ['checkpoint_yes', 'checkpoint_partly', 'checkpoint_not_yet'];

/**
 * Yes / Partly / Not yet under a cycle's last-day checkpoint question in
 * chat (docs/specs/09-goals-and-cycles.md, flow 4). Saves the answer on the
 * cycle, takes the buttons off the question and records the tap — no model
 * call (server/chat/actions.ts answerCheckpoint).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; cycleId: string }> }) {
  const { id: childId, cycleId } = await params;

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
  const action = body?.action as CheckpointAction;
  if (!ACTIONS.includes(action)) return NextResponse.json({ error: 'Unknown answer' }, { status: 400 });

  const result = await answerCheckpoint({ childId, familyId: child.family_id, firstName: child.first_name, channel: 'app' }, cycleId, action);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ status: 'saved', userMessage: result.userMessage, assistantMessage: result.assistantMessage });
}
