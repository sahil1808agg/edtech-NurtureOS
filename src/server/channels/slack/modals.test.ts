import { describe, it, expect, vi } from 'vitest';
import {
  addChildView, readAddChild, checkAddChild, chooseGoalsView, readChosen, checkChooseGoals, uploadReportView, checkUploadReport, AREA_ACTION_ID, type ViewValues,
} from './modals.js';

/**
 * The Add a child, Choose goals and Upload report forms (docs/specs/12-slack-first.md §3–4a):
 * what Slack is sent, and how a submit is read and checked.
 */

vi.mock('../../places/autocomplete.js', () => ({
  placeDetails: vi.fn(async () => ({ address: '12th Main, Indiranagar, Bengaluru', lat: 12.97, lng: 77.64 })),
}));
vi.mock('../../db/goal-suggestions.js', () => ({
  getSuggestions: vi.fn(async () => [{ id: 's-1', title: 'Reads fluently', area: 'reading_writing', reason: 'r', position: 1, status: 'suggested' }]),
}));
vi.mock('../../../lib/db/clients.js', () => ({ serviceClient: () => ({}) }));
vi.mock('./inbound.js', () => ({
  handleReportFile: vi.fn(),
  REPORT_TYPES: new Set(['application/pdf', 'image/jpeg', 'image/png']),
  REPORT_MAX_BYTES: 20 * 1024 * 1024,
}));

/** Slack's state.values for the form, where each block_id and action_id are the same. */
function values(fields: Record<string, unknown>): ViewValues {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { [k]: v }])) as ViewValues;
}

function addChildValues(over: Record<string, unknown> = {}): ViewValues {
  return values({
    firstName: { type: 'plain_text_input', value: ' Aarav ' },
    dob: { type: 'datepicker', selected_date: '2018-04-02' },
    grade: { type: 'plain_text_input', value: 'Class 3' },
    board: { type: 'static_select', selected_option: { value: 'CBSE' } },
    [AREA_ACTION_ID]: { type: 'external_select', selected_option: null },
    consent: { type: 'checkboxes', selected_options: [{ value: 'given' }] },
    ...over,
  });
}

function blockIds(view: Record<string, unknown>): string[] {
  return (view.blocks as Array<{ block_id?: string }>).map(b => b.block_id ?? '');
}

const child = { id: 'c-1', firstName: 'Aarav' };

describe('Add a child form', () => {
  it('asks for every field the web form does, with consent last', () => {
    expect(blockIds(addChildView())).toEqual(['firstName', 'dob', 'grade', 'board', AREA_ACTION_ID, 'consent']);
  });

  it('reads a submit into the shared input', () => {
    const { input, placeId } = readAddChild(addChildValues());
    expect(input).toMatchObject({ firstName: 'Aarav', dob: '2018-04-02', grade: 'Class 3', board: 'CBSE', consent: true });
    expect(placeId).toBeNull();
  });

  it('treats "Not sure" as no board', () => {
    expect(readAddChild(addChildValues({ board: { type: 'static_select', selected_option: { value: 'not_sure' } } })).input.board).toBeNull();
  });

  it('puts the consent error next to the consent box', async () => {
    const result = await checkAddChild(addChildValues({ consent: { type: 'checkboxes', selected_options: [] } }));
    expect(result).toEqual({ ok: false, errors: { consent: expect.stringContaining('consent') } });
  });

  it('resolves the picked area to an address and coordinates', async () => {
    const result = await checkAddChild(addChildValues({ [AREA_ACTION_ID]: { type: 'external_select', selected_option: { value: 'place-1' } } }));
    expect(result).toMatchObject({ ok: true, input: { placeId: 'place-1', address: '12th Main, Indiranagar, Bengaluru', lat: 12.97, lng: 77.64 } });
  });
});

describe('Choose goals form', () => {
  const suggestion = (i: number, title = `Goal ${i}`) => ({
    id: `s-${i}`, title, area: 'reading_writing' as const, reason: 'Typical for Class 3', position: i, status: 'suggested' as const,
  });

  it('offers the suggestions plus three of the parent’s own, for this child', () => {
    const view = chooseGoalsView(child, [suggestion(1), suggestion(2)]);
    expect(blockIds(view)).toEqual(['suggested', 'own_1', 'own_2', 'own_3', '']);
    expect(JSON.parse(view.private_metadata as string)).toEqual({ childId: 'c-1' });
  });

  it('keeps within Slack’s limits: 10 checkboxes, 75-character options', () => {
    const view = chooseGoalsView(child, [suggestion(0, 'x'.repeat(100)), ...Array.from({ length: 11 }, (_, i) => suggestion(i + 1))]);
    const first = (view.blocks as Array<{ element?: { options?: Array<{ text: { text: string } }> } }>)[0];
    const options = first.element?.options ?? [];
    expect(options).toHaveLength(10);
    expect(options[0].text.text).toHaveLength(75);
  });

  it('says suggestions are on their way when there are none yet', () => {
    expect(blockIds(chooseGoalsView(child, []))).toEqual(['', 'own_1', 'own_2', 'own_3', '']);
  });

  it('reads ticked suggestions first, then the parent’s own goals', () => {
    const picked = values({
      suggested: { type: 'checkboxes', selected_options: [{ value: 's-1' }] },
      own_1: { type: 'plain_text_input', value: ' Swims a length ' },
      own_2: { type: 'plain_text_input', value: '' },
      own_3: { type: 'plain_text_input', value: null },
    });
    expect(readChosen(picked)).toEqual([{ suggestionId: 's-1' }, { title: 'Swims a length' }]);
  });

  it('asks for at least one goal, under the suggestions', async () => {
    const result = await checkChooseGoals(child, values({ suggested: { type: 'checkboxes', selected_options: [] } }));
    expect(result).toEqual({ ok: false, errors: { suggested: 'Pick at least one goal.' } });
  });

  it('accepts a ticked suggestion that is still on offer', async () => {
    const result = await checkChooseGoals(child, values({ suggested: { type: 'checkboxes', selected_options: [{ value: 's-1' }] } }));
    expect(result).toEqual({ ok: true, chosen: [{ title: 'Reads fluently', area: 'reading_writing', suggestionId: 's-1' }] });
  });
});

describe('Upload report form', () => {
  const upload = (files: unknown[]) => values({ report: { type: 'file_input', files } });

  it('takes one report file for this child', () => {
    const view = uploadReportView(child);
    const block = (view.blocks as Array<{ element: { type: string; max_files: number } }>)[0];
    expect(block.element).toMatchObject({ type: 'file_input', max_files: 1 });
    expect(JSON.parse(view.private_metadata as string)).toEqual({ childId: 'c-1' });
  });

  it('accepts a PDF', () => {
    expect(checkUploadReport(upload([{ id: 'F1', mimetype: 'application/pdf', size: 1000 }]))).toEqual({ ok: true, fileId: 'F1' });
  });

  it('turns away a missing file, the wrong type, or one that is too big', () => {
    expect(checkUploadReport(upload([]))).toEqual({ ok: false, errors: { report: 'Add the report file.' } });
    expect(checkUploadReport(upload([{ id: 'F1', mimetype: 'application/msword', size: 1000 }]))).toMatchObject({ ok: false });
    expect(checkUploadReport(upload([{ id: 'F1', mimetype: 'image/png', size: 25 * 1024 * 1024 }]))).toMatchObject({ ok: false });
  });
});
