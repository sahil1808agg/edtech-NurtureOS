/**
 * What an activity points the parent to: a curated resource (resources
 * table) or, for an outing, the nearby places found when it was made
 * (pipeline/resolve-local-activities.ts). Shown on the Slack Today card and
 * given to chat, so both can name them — not only the web Today tab's steps.
 */

export interface ResourceLink {
  title: string;
  url: string;
}

export interface NearbyLink {
  name: string;
  distanceKm: number | null;
  url: string | null;
}

const NEARBY_STEP = 'Try one of these nearby:';

/**
 * The places in an outing's "Try one of these nearby:" step — one line per
 * place, written by resolve-local-activities.ts as
 * "- Name — 4.8★ — 0.3 km — address — https://maps…" (rating and distance
 * only when known).
 */
export function nearbyFromSteps(steps: string[]): NearbyLink[] {
  const step = steps.find(s => s.startsWith(NEARBY_STEP));
  if (!step) return [];
  return step
    .split('\n')
    .slice(1)
    .filter(line => line.startsWith('- '))
    .map(line => {
      const [name, ...details] = line.slice(2).split(' — ');
      const km = details.find(d => /^\d+(\.\d+)? km$/.test(d));
      return {
        name: name.trim(),
        distanceKm: km ? Number(km.replace(' km', '')) : null,
        url: details.find(d => d.startsWith('http')) ?? null,
      };
    })
    .filter(p => p.name);
}
