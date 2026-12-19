import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../lib/db/server';
import { serviceClient } from '../../../lib/db/clients';
import { isBoard } from '../../../lib/boards';

export const runtime = 'nodejs';

/**
 * Adds a child to the caller's family, and records consent in the same request.
 *
 * The two are deliberately not separable: a child with no consent row is a child
 * nothing can be done with, and the PRD's gate is that no processing happens
 * without a live consent. Capturing it at the moment the parent adds the child
 * is the only point where the person granting it is unambiguously present.
 *
 * grant_child_consent derives family_id from the child rather than taking it
 * from the caller, so a mismatched consent cannot be created at all.
 */
export async function POST(request: Request) {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const firstName = typeof body?.firstName === 'string' ? body.firstName.trim() : '';
  const dob = typeof body?.dob === 'string' ? body.dob : '';
  const grade = typeof body?.grade === 'string' ? body.grade.trim() : '';
  const address = typeof body?.address === 'string' && body.address.trim() ? body.address.trim() : null;
  const lat = typeof body?.lat === 'number' ? body.lat : null;
  const lng = typeof body?.lng === 'number' ? body.lng : null;
  const placeId = typeof body?.placeId === 'string' && body.placeId.trim() ? body.placeId.trim() : null;
  const consentGiven = body?.consent === true;
  const board = body?.board ?? null;
  if (board !== null && !isBoard(board)) {
    return NextResponse.json({ error: 'Pick a school board from the list.' }, { status: 400 });
  }

  if (address && (lat == null || lng == null)) {
    return NextResponse.json({ error: 'That location could not be resolved — pick it from the dropdown again.' }, { status: 400 });
  }

  if (!firstName) return NextResponse.json({ error: 'Your child’s first name is required.' }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return NextResponse.json({ error: 'A date of birth is required.' }, { status: 400 });
  }
  if (new Date(dob) > new Date()) {
    return NextResponse.json({ error: 'That date of birth is in the future.' }, { status: 400 });
  }
  if (!grade) return NextResponse.json({ error: 'A class or grade is required.' }, { status: 400 });
  if (!consentGiven) {
    return NextResponse.json(
      { error: 'We cannot analyse a report without your consent for this child.' },
      { status: 400 },
    );
  }

  const admin = serviceClient();

  const { data: child, error: childError } = await admin
    .from('children')
    .insert({ family_id: user.familyId, first_name: firstName, dob, grade, board, address, lat, lng, place_id: placeId })
    .select('id')
    .single();

  if (childError || !child) {
    return NextResponse.json({ error: `Could not add your child: ${childError?.message}` }, { status: 500 });
  }

  const { error: consentError } = await admin.rpc('grant_child_consent', {
    p_child_id: child.id,
    p_granted_by: user.id,
    p_method: 'parent_web_form',
    p_purposes: ['report_analysis', 'plan_generation'],
  });

  if (consentError) {
    // A child we cannot act on is worse than no child — do not leave one behind.
    await admin.from('children').delete().eq('id', child.id);
    return NextResponse.json(
      { error: `Could not record consent: ${consentError.message}` },
      { status: 500 },
    );
  }

  return NextResponse.json({ childId: child.id }, { status: 201 });
}
