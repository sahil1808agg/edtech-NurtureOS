import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../lib/db/server';
import { createChildWithConsent } from '../../../server/children/create';

export const runtime = 'nodejs';

/**
 * Adds a child to the caller's family, and records consent in the same request
 * (server/children/create.ts, shared with Slack's Add a child form).
 */
export async function POST(request: Request) {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const result = await createChildWithConsent(
    {
      firstName: typeof body?.firstName === 'string' ? body.firstName.trim() : '',
      dob: typeof body?.dob === 'string' ? body.dob : '',
      grade: typeof body?.grade === 'string' ? body.grade.trim() : '',
      board: body?.board ?? null,
      address: typeof body?.address === 'string' && body.address.trim() ? body.address.trim() : null,
      lat: typeof body?.lat === 'number' ? body.lat : null,
      lng: typeof body?.lng === 'number' ? body.lng : null,
      placeId: typeof body?.placeId === 'string' && body.placeId.trim() ? body.placeId.trim() : null,
      consent: body?.consent === true,
    },
    { familyId: user.familyId, profileId: user.id, method: 'parent_web_form' },
  );

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ childId: result.childId }, { status: 201 });
}
