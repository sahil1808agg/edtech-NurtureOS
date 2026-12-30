import { BOARDS, BOARD_LABEL, isBoard } from '../../../lib/boards.js';
import { validateNewChild, createChildWithConsent, type NewChildInput, type NewChildField } from '../../children/create.js';
import { MAX_CHOSEN, MAX_TITLE, parseChosen } from '../../goals/chosen.js';
import { placeDetails } from '../../places/autocomplete.js';
import { getSuggestions, type GoalSuggestion } from '../../db/goal-suggestions.js';
import { getGoals } from '../../db/goals.js';
import { listFamilyChildren, setActiveChild, type ChannelLink, type FamilyChild } from '../../db/channel-links.js';
import { requestGoalSuggestions } from '../../pipeline/request-goal-suggestions.js';
import { setChosenGoalsFromChat } from '../../chat/actions.js';
import type { ChosenGoal } from '../../queue/jobs/goals-generate.js';
import { postMessage, type SlackBlock } from './client.js';
import { plainMessage } from './format.js';
import { deliverToSlack } from './deliver.js';
import { handleReportFile, REPORT_TYPES, REPORT_MAX_BYTES } from './inbound.js';

/**
 * The Add a child, Choose goals and Upload report forms (Slack modals) and what happens when
 * they're submitted — docs/specs/12-slack-first.md §3–4a. The interactions
 * route opens them within the click's 3s trigger window and returns any
 * field errors straight back to Slack, so everything here that decides
 * whether a submit is accepted runs before the route answers.
 */

export const ADD_CHILD_CALLBACK = 'add_child';
export const CHOOSE_GOALS_CALLBACK = 'choose_goals';
export const UPLOAD_REPORT_CALLBACK = 'upload_report';
/** The Area field's action_id — the options route answers its searches. */
export const AREA_ACTION_ID = 'area';

/** Slack caps option text (and descriptions) at 75 characters, and a checkbox group at 10 options. */
const OPTION_TEXT_MAX = 75;
const MAX_CHECKBOX_OPTIONS = 10;
const OWN_GOAL_FIELDS = 3;
const NOT_SURE = 'not_sure';

const CONSENT_TEXT =
  'I am this child’s parent or guardian, and I consent to NurtureOS analysing their school reports and making plans for them.';

/** Slack's state.values: block_id → action_id → the element's value. */
export type ViewValues = Record<string, Record<string, SlackElementValue>>;

interface SlackElementValue {
  type: string;
  value?: string | null;
  selected_date?: string | null;
  selected_option?: { value: string; text?: { text: string } } | null;
  selected_options?: Array<{ value: string }>;
  /** file_input: files the parent picked, already uploaded to Slack. */
  files?: Array<{ id: string; name?: string; mimetype?: string; size?: number }>;
}

/** Field errors for view_submission's response_action: "errors", keyed by block_id. */
export type FieldErrors = Record<string, string>;

function plain(text: string) {
  return { type: 'plain_text', text, emoji: true };
}

function clip(text: string, max = OPTION_TEXT_MAX): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function modal(callbackId: string, title: string, submit: string, blocks: SlackBlock[], privateMetadata?: string): SlackBlock {
  return {
    type: 'modal',
    callback_id: callbackId,
    title: plain(title),
    submit: plain(submit),
    close: plain('Cancel'),
    blocks,
    ...(privateMetadata ? { private_metadata: privateMetadata } : {}),
  };
}

function field(values: ViewValues, block: string): SlackElementValue | undefined {
  return values[block]?.[block];
}

// ---------- Add a child ----------

export function addChildView(): SlackBlock {
  return modal(ADD_CHILD_CALLBACK, 'Add your child', 'Add child', [
    { type: 'input', block_id: 'firstName', label: plain('First name'), element: { type: 'plain_text_input', action_id: 'firstName', max_length: 60 } },
    { type: 'input', block_id: 'dob', label: plain('Date of birth'), element: { type: 'datepicker', action_id: 'dob' } },
    {
      type: 'input',
      block_id: 'grade',
      label: plain('Class or grade'),
      element: { type: 'plain_text_input', action_id: 'grade', max_length: 40, placeholder: plain('EYP3, Grade 1, Year 2…') },
    },
    {
      type: 'input',
      block_id: 'board',
      optional: true,
      label: plain('School board'),
      element: {
        type: 'static_select',
        action_id: 'board',
        placeholder: plain('Not sure'),
        options: [...BOARDS.map(b => ({ text: plain(BOARD_LABEL[b]), value: b })), { text: plain('Not sure'), value: NOT_SURE }],
      },
    },
    {
      type: 'input',
      block_id: AREA_ACTION_ID,
      optional: true,
      label: plain('Where you live'),
      hint: plain('Your neighbourhood or area — used to suggest places nearby.'),
      element: { type: 'external_select', action_id: AREA_ACTION_ID, min_query_length: 3, placeholder: plain('Start typing your area') },
    },
    {
      type: 'input',
      block_id: 'consent',
      // Optional to Slack so an unticked box gets our message, not Slack's generic "required".
      optional: true,
      label: plain('Consent'),
      element: { type: 'checkboxes', action_id: 'consent', options: [{ text: plain(CONSENT_TEXT), value: 'given' }] },
    },
  ]);
}

/** The form as NewChildInput, with the Area's place id still to resolve. Exported for tests. */
export function readAddChild(values: ViewValues): { input: NewChildInput; placeId: string | null } {
  const board = field(values, 'board')?.selected_option?.value ?? null;
  const placeId = field(values, AREA_ACTION_ID)?.selected_option?.value ?? null;
  return {
    input: {
      firstName: field(values, 'firstName')?.value?.trim() ?? '',
      dob: field(values, 'dob')?.selected_date ?? '',
      grade: field(values, 'grade')?.value?.trim() ?? '',
      board: board && isBoard(board) ? board : null,
      address: null,
      lat: null,
      lng: null,
      placeId,
      consent: Boolean(field(values, 'consent')?.selected_options?.some(o => o.value === 'given')),
    },
    placeId,
  };
}

const BLOCK_FOR_FIELD: Record<NewChildField, string> = {
  firstName: 'firstName',
  dob: 'dob',
  grade: 'grade',
  board: 'board',
  area: AREA_ACTION_ID,
  consent: 'consent',
};

export type AddChildCheck = { ok: true; input: NewChildInput } | { ok: false; errors: FieldErrors };

/** Validates the form and resolves the Area to an address — before the route answers Slack. */
export async function checkAddChild(values: ViewValues): Promise<AddChildCheck> {
  const { input, placeId } = readAddChild(values);
  const invalid = validateNewChild(input);
  if (invalid) return { ok: false, errors: { [BLOCK_FOR_FIELD[invalid.field]]: invalid.message } };

  if (!placeId) return { ok: true, input };
  try {
    const place = await placeDetails(placeId);
    return { ok: true, input: { ...input, address: place.address || null, lat: place.lat, lng: place.lng } };
  } catch (err) {
    console.error('[slack/modals] resolving area failed:', err);
    return { ok: false, errors: { [AREA_ACTION_ID]: 'That area could not be looked up — pick it again, or leave it empty.' } };
  }
}

/** After the form has closed: save the child with consent, make them the DM's child, and start goal suggestions. */
export async function addChildFromSlack(link: ChannelLink, input: NewChildInput): Promise<void> {
  const result = await createChildWithConsent(input, { familyId: link.familyId, profileId: link.profileId, method: 'parent_slack_form' });
  if (!result.ok) {
    await postMessage(link.dmChannelId, plainMessage(`I couldn’t add ${input.firstName || 'your child'}: ${result.error}`));
    return;
  }
  if (result.repeated) return;

  await setActiveChild(link.id, result.childId);
  await postMessage(link.dmChannelId, plainMessage(`*${input.firstName}*’s added ✅ Finding goals that suit a ${input.grade} child…`));

  const suggestions = await requestGoalSuggestions(result.childId);
  if (!suggestions.ok) console.error(`[slack/modals] goal suggestions for child ${result.childId} not started: ${suggestions.error}`);
}

// ---------- Choose goals ----------

export function chooseGoalsView(child: { id: string; firstName: string }, suggestions: GoalSuggestion[]): SlackBlock {
  const offered = suggestions.slice(0, MAX_CHECKBOX_OPTIONS);
  const blocks: SlackBlock[] = [];

  if (offered.length) {
    blocks.push({
      type: 'input',
      block_id: 'suggested',
      optional: true,
      label: plain(`Suggested for ${child.firstName}`),
      element: {
        type: 'checkboxes',
        action_id: 'suggested',
        options: offered.map(s => ({ text: plain(clip(s.title)), description: plain(clip(s.reason)), value: s.id })),
      },
    });
  } else {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: 'Suggestions are still coming. You’ll get a message when they’re ready — or write your own goals now.' } });
  }

  for (let i = 1; i <= OWN_GOAL_FIELDS; i++) {
    blocks.push({
      type: 'input',
      block_id: `own_${i}`,
      optional: true,
      label: plain(i === 1 ? 'Your own goals' : 'Another goal of your own'),
      element: {
        type: 'plain_text_input',
        action_id: `own_${i}`,
        max_length: MAX_TITLE,
        ...(i === 1 ? { placeholder: plain(`e.g. ${child.firstName} reads on their own for 20 minutes`) } : {}),
      },
    });
  }

  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `Pick up to ${MAX_CHOSEN}. You can change these later by chatting.` }] });
  return modal(CHOOSE_GOALS_CALLBACK, 'Choose goals', 'Set these goals', blocks, JSON.stringify({ childId: child.id }));
}

/** The form's picks in parseChosen's shape: ticked suggestions first, then the parent's own. Exported for tests. */
export function readChosen(values: ViewValues): unknown[] {
  const ticked = (field(values, 'suggested')?.selected_options ?? []).map(o => ({ suggestionId: o.value }));
  const own: unknown[] = [];
  for (let i = 1; i <= OWN_GOAL_FIELDS; i++) {
    const title = field(values, `own_${i}`)?.value?.trim();
    if (title) own.push({ title });
  }
  return [...ticked, ...own];
}

/** The child in a Choose goals form's private_metadata, if it's one of this family's. */
export async function childFromMetadata(link: ChannelLink, privateMetadata: string | undefined): Promise<FamilyChild | null> {
  let childId: unknown;
  try {
    childId = (JSON.parse(privateMetadata ?? '') as { childId?: unknown }).childId;
  } catch {
    return null;
  }
  const children = await listFamilyChildren(link.familyId);
  return children.find(c => c.id === childId) ?? null;
}

export type OpenChooseGoals = { ok: true; view: SlackBlock } | { ok: false; message: string };

/** The Choose goals form for one of the family's children — unless they already have goals. */
export async function chooseGoalsFor(link: ChannelLink, childId: string): Promise<OpenChooseGoals> {
  const child = (await listFamilyChildren(link.familyId)).find(c => c.id === childId);
  if (!child) return { ok: false, message: 'That child isn’t on your NurtureOS account.' };
  if ((await getGoals(child.id, { statuses: ['active'] })).length) {
    return { ok: false, message: `${child.firstName} already has goals. Tell me here if you’d like to change them.` };
  }
  return { ok: true, view: chooseGoalsView(child, await getSuggestions(child.id)) };
}

/** Where a parseChosen error goes: under the suggestions, or the first own-goal box when there were none. */
function chosenErrorBlock(values: ViewValues): string {
  return values.suggested ? 'suggested' : 'own_1';
}

export type ChooseGoalsCheck = { ok: true; chosen: ChosenGoal[] } | { ok: false; errors: FieldErrors };

export async function checkChooseGoals(child: FamilyChild, values: ViewValues): Promise<ChooseGoalsCheck> {
  const chosen = await parseChosen(child.id, readChosen(values));
  if (typeof chosen === 'string') {
    const message = chosen.includes('no longer on offer') ? 'Those suggestions have changed — close this form and open it again.' : chosen;
    return { ok: false, errors: { [chosenErrorBlock(values)]: message } };
  }
  return { ok: true, chosen };
}

/** After the form has closed: start goals.generate; its placeholder in the DM turns into the goals. */
export async function chooseGoalsFromSlack(link: ChannelLink, child: FamilyChild, chosen: ChosenGoal[]): Promise<void> {
  if (child.id !== link.activeChildId) await setActiveChild(link.id, child.id);
  const result = await setChosenGoalsFromChat({ childId: child.id, familyId: link.familyId, firstName: child.firstName, channel: 'slack' }, chosen);
  if (!result.ok) {
    await postMessage(link.dmChannelId, plainMessage(result.error));
    return;
  }
  await deliverToSlack(result.assistantMessage, { dmChannelId: link.dmChannelId });
}

// ---------- Upload report ----------

export function uploadReportView(child: { id: string; firstName: string }): SlackBlock {
  return modal(
    UPLOAD_REPORT_CALLBACK,
    'Upload a report',
    'Upload',
    [
      {
        type: 'input',
        block_id: 'report',
        label: plain(`${child.firstName}’s school report`),
        hint: plain('A PDF, or a clear JPEG or PNG photo. Up to 20MB.'),
        element: { type: 'file_input', action_id: 'report', filetypes: ['pdf', 'jpg', 'jpeg', 'png'], max_files: 1 },
      },
    ],
    JSON.stringify({ childId: child.id }),
  );
}

export type UploadReportCheck = { ok: true; fileId: string } | { ok: false; errors: FieldErrors };

/** The uploaded file, if it's one the report pipeline can read — checked before the form closes. */
export function checkUploadReport(values: ViewValues): UploadReportCheck {
  const file = field(values, 'report')?.files?.[0];
  if (!file) return { ok: false, errors: { report: 'Add the report file.' } };
  if (file.mimetype && !REPORT_TYPES.has(file.mimetype)) return { ok: false, errors: { report: 'That isn’t a PDF, JPEG or PNG.' } };
  if (file.size && file.size > REPORT_MAX_BYTES) return { ok: false, errors: { report: 'That file is over 20MB — please upload a smaller copy.' } };
  return { ok: true, fileId: file.id };
}

/** After the form has closed: the same as a report dropped into the DM, with its progress messages there. */
export async function uploadReportFromSlack(link: ChannelLink, child: FamilyChild, fileId: string): Promise<void> {
  if (child.id !== link.activeChildId) await setActiveChild(link.id, child.id);
  await handleReportFile(link, child, fileId);
}
