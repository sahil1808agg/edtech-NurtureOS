import { NextResponse, after } from 'next/server';
import { verifyRequest } from '../../../../server/channels/slack/verify';
import { decodeButton, ADD_CHILD_ACTION_ID, CHOOSE_GOALS_ACTION_ID } from '../../../../server/channels/slack/format';
import { handleButtonClick } from '../../../../server/channels/slack/inbound';
import { respond, viewsOpen, type SlackBlock } from '../../../../server/channels/slack/client';
import {
  ADD_CHILD_CALLBACK,
  CHOOSE_GOALS_CALLBACK,
  UPLOAD_REPORT_CALLBACK,
  addChildView,
  checkAddChild,
  addChildFromSlack,
  chooseGoalsFor,
  childFromMetadata,
  checkChooseGoals,
  chooseGoalsFromSlack,
  uploadReportView,
  checkUploadReport,
  uploadReportFromSlack,
  type FieldErrors,
  type ViewValues,
} from '../../../../server/channels/slack/modals';
import { getLinkBySlackUser, listFamilyChildren } from '../../../../server/db/channel-links';

export const runtime = 'nodejs';
export const maxDuration = 300;

interface InteractionPayload {
  type: string;
  team?: { id: string };
  user?: { id: string; team_id?: string };
  channel?: { id: string };
  trigger_id?: string;
  response_url?: string;
  message?: { blocks?: SlackBlock[] };
  actions?: Array<{ action_id: string; value?: string }>;
  view?: { callback_id?: string; private_metadata?: string; state?: { values?: ViewValues } };
}

/**
 * Slack interactivity: a parent tapping a button on one of the bot's
 * messages — Done / Not today on the Today card, a chat next-step button, the
 * child picker (docs/specs/11-slack-channel.md §4) — or opening and
 * submitting the Add a child, Choose goals and Upload report forms
 * (docs/specs/12-slack-first.md §3–4a). Buttons are acknowledged at once and
 * the work runs in after(), answering through the payload's response_url.
 * Forms are different: Slack's trigger_id lasts 3s, and a submit's field
 * errors must be in the response, so both happen before the route answers.
 * Link buttons (Connect, Open in NurtureOS) also land here and need only the ack.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!verifyRequest(request, rawBody)) return NextResponse.json({ error: 'Bad signature' }, { status: 401 });

  const form = new URLSearchParams(rawBody);
  let payload: InteractionPayload;
  try {
    payload = JSON.parse(form.get('payload') ?? '');
  } catch {
    return NextResponse.json({ error: 'Bad payload' }, { status: 400 });
  }

  if (payload.type === 'view_submission') return viewSubmission(payload);
  if (payload.type !== 'block_actions' || !payload.team || !payload.user) return new NextResponse(null, { status: 200 });

  const action = payload.actions?.[0];
  if (action?.action_id === ADD_CHILD_ACTION_ID && payload.trigger_id) {
    try {
      await viewsOpen(payload.trigger_id, addChildView());
    } catch (err) {
      console.error('[slack/interactions] opening Add a child failed:', err);
    }
    return new NextResponse(null, { status: 200 });
  }

  if (action?.action_id === CHOOSE_GOALS_ACTION_ID && payload.trigger_id) {
    await openChooseGoals(payload.team.id, payload.user.id, action.value ?? '', payload.trigger_id, payload.response_url);
    return new NextResponse(null, { status: 200 });
  }

  if (!payload.channel || !payload.response_url) return new NextResponse(null, { status: 200 });
  const button = decodeButton(action?.value);
  if (!button) return new NextResponse(null, { status: 200 });

  // Upload report opens a form rather than asking for the file in the DM.
  if (button.kind === 'action' && button.action === 'upload_report' && payload.trigger_id) {
    await openUploadReport(payload.team.id, payload.user.id, button.c, payload.trigger_id, payload.response_url);
    return new NextResponse(null, { status: 200 });
  }

  const click = {
    teamId: payload.team.id,
    userId: payload.user.id,
    dmChannelId: payload.channel.id,
    responseUrl: payload.response_url,
    payload: button,
    messageBlocks: payload.message?.blocks ?? [],
  };
  after(async () => {
    try {
      await handleButtonClick(click);
    } catch (err) {
      console.error('[slack/interactions] handling click failed:', err);
    }
  });

  return new NextResponse(null, { status: 200 });
}

/** The Choose goals button: the form for that child, or a note (only to them) saying why not. */
async function openChooseGoals(teamId: string, userId: string, childId: string, triggerId: string, responseUrl?: string): Promise<void> {
  const say = async (text: string) => {
    if (responseUrl) await respond(responseUrl, { text, replace_original: false, response_type: 'ephemeral' });
  };
  try {
    const link = await getLinkBySlackUser(teamId, userId);
    if (!link) return await say('Send me any message to get started with NurtureOS.');
    const opened = await chooseGoalsFor(link, childId);
    if (!opened.ok) return await say(opened.message);
    await viewsOpen(triggerId, opened.view);
  } catch (err) {
    console.error('[slack/interactions] opening Choose goals failed:', err);
  }
}

/** The Upload report button: the form for that child, if they're one of this parent's. */
async function openUploadReport(teamId: string, userId: string, childId: string, triggerId: string, responseUrl: string): Promise<void> {
  try {
    const link = await getLinkBySlackUser(teamId, userId);
    const child = link ? (await listFamilyChildren(link.familyId)).find(c => c.id === childId) : null;
    if (!child) {
      await respond(responseUrl, { text: 'That child isn’t on your NurtureOS account.', replace_original: false, response_type: 'ephemeral' });
      return;
    }
    await viewsOpen(triggerId, uploadReportView(child));
  } catch (err) {
    console.error('[slack/interactions] opening Upload report failed:', err);
  }
}

function fieldErrors(errors: FieldErrors) {
  return NextResponse.json({ response_action: 'errors', errors });
}

/** An empty 200 closes the form. */
function closeForm() {
  return new NextResponse(null, { status: 200 });
}

async function viewSubmission(payload: InteractionPayload) {
  const teamId = payload.team?.id ?? payload.user?.team_id;
  const userId = payload.user?.id;
  const values = payload.view?.state?.values ?? {};
  const link = teamId && userId ? await getLinkBySlackUser(teamId, userId) : null;
  if (!link) return closeForm();

  switch (payload.view?.callback_id) {
    case ADD_CHILD_CALLBACK: {
      const checked = await checkAddChild(values);
      if (!checked.ok) return fieldErrors(checked.errors);
      after(async () => {
        try {
          await addChildFromSlack(link, checked.input);
        } catch (err) {
          console.error('[slack/interactions] adding child failed:', err);
        }
      });
      return closeForm();
    }

    case CHOOSE_GOALS_CALLBACK: {
      // A tampered private_metadata names someone else's child.
      const child = await childFromMetadata(link, payload.view?.private_metadata);
      if (!child) return fieldErrors({ [values.suggested ? 'suggested' : 'own_1']: 'That child isn’t on your NurtureOS account.' });
      const checked = await checkChooseGoals(child, values);
      if (!checked.ok) return fieldErrors(checked.errors);
      after(async () => {
        try {
          await chooseGoalsFromSlack(link, child, checked.chosen);
        } catch (err) {
          console.error('[slack/interactions] setting chosen goals failed:', err);
        }
      });
      return closeForm();
    }

    case UPLOAD_REPORT_CALLBACK: {
      const child = await childFromMetadata(link, payload.view?.private_metadata);
      if (!child) return fieldErrors({ report: 'That child isn’t on your NurtureOS account.' });
      const checked = checkUploadReport(values);
      if (!checked.ok) return fieldErrors(checked.errors);
      after(async () => {
        try {
          await uploadReportFromSlack(link, child, checked.fileId);
        } catch (err) {
          console.error('[slack/interactions] uploading report failed:', err);
        }
      });
      return closeForm();
    }

    default:
      return closeForm();
  }
}
