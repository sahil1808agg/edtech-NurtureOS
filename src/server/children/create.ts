import { serviceClient } from '../../lib/db/clients.js';
import { isBoard, type Board } from '../../lib/boards.js';

/**
 * Adds a child to a family and records consent in the same step — shared by
 * the web form (POST /api/children) and Slack's Add a child form
 * (docs/specs/12-slack-first.md §3).
 *
 * The two are deliberately not separable: a child with no consent row is a child
 * nothing can be done with, and the PRD's gate is that no processing happens
 * without a live consent. Capturing it at the moment the parent adds the child
 * is the only point where the person granting it is unambiguously present.
 *
 * grant_child_consent derives family_id from the child rather than taking it
 * from the caller, so a mismatched consent cannot be created at all.
 */

export interface NewChildInput {
  firstName: string;
  dob: string;
  grade: string;
  board: Board | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  placeId: string | null;
  consent: boolean;
}

/** Which field an error belongs to — Slack shows it next to that field. */
export type NewChildField = 'firstName' | 'dob' | 'grade' | 'board' | 'area' | 'consent';

export type NewChildError = { field: NewChildField; message: string };

/** A double click on submit sends the form twice; the same child within this window is the same request. */
const REPEAT_WINDOW_MS = 60 * 1000;

/** The form's rules, the same for every caller. Null when the input is fine. */
export function validateNewChild(input: NewChildInput, today = new Date()): NewChildError | null {
  if (input.board !== null && !isBoard(input.board)) return { field: 'board', message: 'Pick a school board from the list.' };
  if (input.address && (input.lat == null || input.lng == null)) {
    return { field: 'area', message: 'That location could not be resolved — pick it from the dropdown again.' };
  }
  if (!input.firstName) return { field: 'firstName', message: 'Your child’s first name is required.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dob)) return { field: 'dob', message: 'A date of birth is required.' };
  if (new Date(input.dob) > today) return { field: 'dob', message: 'That date of birth is in the future.' };
  if (!input.grade) return { field: 'grade', message: 'A class or grade is required.' };
  if (!input.consent) return { field: 'consent', message: 'We cannot analyse a report without your consent for this child.' };
  return null;
}

export type CreateChildResult =
  | { ok: true; childId: string; repeated: boolean }
  | { ok: false; status: number; error: string; field?: NewChildField };

export async function createChildWithConsent(
  input: NewChildInput,
  by: { familyId: string; profileId: string; method: 'parent_web_form' | 'parent_slack_form' },
): Promise<CreateChildResult> {
  const invalid = validateNewChild(input);
  if (invalid) return { ok: false, status: 400, error: invalid.message, field: invalid.field };

  const admin = serviceClient();

  const { data: recent } = await admin
    .from('children')
    .select('id')
    .eq('family_id', by.familyId)
    .eq('first_name', input.firstName)
    .eq('dob', input.dob)
    .gte('created_at', new Date(Date.now() - REPEAT_WINDOW_MS).toISOString())
    .limit(1)
    .maybeSingle();
  if (recent) return { ok: true, childId: recent.id as string, repeated: true };

  const { data: child, error: childError } = await admin
    .from('children')
    .insert({
      family_id: by.familyId,
      first_name: input.firstName,
      dob: input.dob,
      grade: input.grade,
      board: input.board,
      address: input.address,
      lat: input.lat,
      lng: input.lng,
      place_id: input.placeId,
    })
    .select('id')
    .single();
  if (childError || !child) return { ok: false, status: 500, error: `Could not add your child: ${childError?.message}` };

  const { error: consentError } = await admin.rpc('grant_child_consent', {
    p_child_id: child.id,
    p_granted_by: by.profileId,
    p_method: by.method,
    p_purposes: ['report_analysis', 'plan_generation'],
  });

  if (consentError) {
    // A child we cannot act on is worse than no child — do not leave one behind.
    await admin.from('children').delete().eq('id', child.id);
    return { ok: false, status: 500, error: `Could not record consent: ${consentError.message}` };
  }

  return { ok: true, childId: child.id as string, repeated: false };
}
