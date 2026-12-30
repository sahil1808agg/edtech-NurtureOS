import { NextResponse } from 'next/server';
import { routeClient, currentUser } from '../../../../lib/db/server';
import { autocompletePlaces, PlacesError } from '../../../../server/places/autocomplete';

export const runtime = 'nodejs';

/**
 * Proxies Places Autocomplete (New) so the API key stays server-side.
 * Requires a signed-in user — this is billed per request, and an open
 * proxy would let anyone run up the project's Places quota.
 */
export async function GET(request: Request) {
  const db = await routeClient();
  const user = await currentUser(db);
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const input = new URL(request.url).searchParams.get('input') ?? '';
  try {
    return NextResponse.json({ suggestions: await autocompletePlaces(input) });
  } catch (err) {
    if (err instanceof PlacesError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
