/**
 * The fixed set of areas a finding belongs to — what the report page, the
 * plan page's report list and the chat summary group findings under. The
 * analyse model picks one per claim (prompts/analyse.ts); findings saved
 * before migration 0021 have none and group under null.
 *
 * Kept free of server imports so client and server code can both use it.
 */
export const FINDING_AREAS = [
  'reading_writing',
  'maths',
  'communication',
  'social_emotional',
  'arts',
  'music_movement',
  'additional_languages',
  'other',
] as const;

export type FindingArea = (typeof FINDING_AREAS)[number];

export const FINDING_AREA_LABEL: Record<FindingArea, string> = {
  reading_writing: 'Reading & writing',
  maths: 'Maths',
  communication: 'Communication',
  social_emotional: 'Social & emotional',
  arts: 'Arts',
  music_movement: 'Music & movement',
  additional_languages: 'Additional languages',
  other: 'Other',
};

export function isFindingArea(value: unknown): value is FindingArea {
  return typeof value === 'string' && (FINDING_AREAS as readonly string[]).includes(value);
}

/**
 * Groups findings by area in FINDING_AREAS order, strengths before growth
 * within each area, otherwise keeping the input order. Findings with no area
 * (saved before areas existed) come last under area null.
 */
export function groupFindingsByArea<T extends { area?: string | null; kind: string }>(
  findings: T[],
): { area: FindingArea | null; findings: T[] }[] {
  const order = (f: T) => (isFindingArea(f.area) ? FINDING_AREAS.indexOf(f.area) : FINDING_AREAS.length);
  const groups = new Map<FindingArea | null, T[]>();
  for (const f of [...findings].sort((a, b) => order(a) - order(b) || Number(a.kind !== 'strength') - Number(b.kind !== 'strength'))) {
    const area = isFindingArea(f.area) ? f.area : null;
    groups.set(area, [...(groups.get(area) ?? []), f]);
  }
  return [...groups].map(([area, list]) => ({ area, findings: list }));
}
