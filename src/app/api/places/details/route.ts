import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../lib/db/server';
import { placeDetails, PlacesError } from '../../../../server/places/autocomplete';

export const runtime = 'nodejs';

/** Resolves a placeId from the autocomplete proxy to a formatted address + lat/lng. */
export async function GET(request: Request) {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const placeId = new URL(request.url).searchParams.get('placeId')?.trim() ?? '';
  if (!placeId) return NextResponse.json({ error: 'placeId is required' }, { status: 400 });

  try {
    return NextResponse.json(await placeDetails(placeId));
  } catch (err) {
    if (err instanceof PlacesError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
