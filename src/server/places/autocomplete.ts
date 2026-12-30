/**
 * Places Autocomplete (New) and place details for picking a child's area —
 * behind the web form's proxy routes (/api/places/*) and Slack's Area field
 * (/api/slack/options, docs/specs/12-slack-first.md §3). The API key stays
 * server-side; it's billed per request, so callers must be signed in or
 * signature-checked.
 */

export class PlacesError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function apiKey(): string {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new PlacesError('Location lookup is not configured', 503);
  return key;
}

export interface PlaceSuggestion {
  placeId: string;
  text: string;
}

/** Up to Google's default five suggestions; none for under 3 characters. */
export async function autocompletePlaces(input: string): Promise<PlaceSuggestion[]> {
  const query = input.trim();
  if (query.length < 3) return [];

  const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey() },
    body: JSON.stringify({ input: query }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new PlacesError(`Places API error ${res.status}: ${body.slice(0, 300)}`, 502);
  }

  const data = (await res.json()) as {
    suggestions?: { placePrediction?: { placeId?: string; text?: { text?: string } } }[];
  };
  return (data.suggestions ?? [])
    .map(s => ({ placeId: s.placePrediction?.placeId, text: s.placePrediction?.text?.text }))
    .filter((s): s is PlaceSuggestion => !!s.placeId && !!s.text);
}

export interface PlaceDetails {
  address: string;
  lat: number | null;
  lng: number | null;
}

export async function placeDetails(placeId: string): Promise<PlaceDetails> {
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
    headers: { 'X-Goog-Api-Key': apiKey(), 'X-Goog-FieldMask': 'formattedAddress,location' },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new PlacesError(`Places API error ${res.status}: ${body.slice(0, 300)}`, 502);
  }

  const data = (await res.json()) as { formattedAddress?: string; location?: { latitude?: number; longitude?: number } };
  if (!data.location) throw new PlacesError('No coordinates for that place', 502);
  return { address: data.formattedAddress ?? '', lat: data.location.latitude ?? null, lng: data.location.longitude ?? null };
}
