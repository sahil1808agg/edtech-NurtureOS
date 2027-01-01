import type { FindingArea } from '../../lib/finding-areas.js';

/**
 * Weekly capacity — how much a child can realistically take on in a week,
 * and so how many goals can run at once and how big each cycle may be. Done
 * in code rather than left to the model so the load is predictable: not so
 * much the child can't keep up, not so little that no progress shows. See
 * docs/specs/09-goals-and-cycles.md, "Weekly capacity". The numbers are
 * starting values to tune after real use.
 */

export interface WeeklyCapacity {
  /** Home-learning minutes per week. Outings (kind "local") are counted separately. */
  weeklyMinutes: number;
  weekdayMinutes: number;
  weekendDayMinutes: number;
  /** "parent" when family_constraints.weekly_minutes is set, else the age-based estimate. */
  source: 'parent' | 'age';
}

// Home-learning time on top of school, by age band (upper bound in months, exclusive).
const AGE_BANDS: Array<{ maxMonths: number; weekday: number; weekend: number }> = [
  { maxMonths: 72, weekday: 15, weekend: 20 }, // up to 5
  { maxMonths: 108, weekday: 20, weekend: 30 }, // 6–8
  { maxMonths: 156, weekday: 30, weekend: 40 }, // 9–12
  { maxMonths: Infinity, weekday: 40, weekend: 50 }, // 13+
];

/** More goals in parallel than this dilutes attention, whatever the time. */
export const MAX_ACTIVE_GOALS = 4;

/** Below this a cycle is too thin to show progress (minutes per week). */
export const MIN_WEEKLY_DOSE: Record<FindingArea, number> = {
  reading_writing: 30, // 3 sessions × 10 min
  maths: 30,
  communication: 30,
  additional_languages: 30,
  social_emotional: 20, // 2 × 10
  arts: 20,
  music_movement: 30, // 2 × 15 at home (outside sessions aren't counted)
  other: 20,
};

/** The largest minimum dose — what maxActiveGoals plans for before the goals' areas are known. */
const LARGEST_MIN_DOSE = Math.max(...Object.values(MIN_WEEKLY_DOSE));

export function weeklyCapacity(ageMonths: number, parentWeeklyMinutes: number | null): WeeklyCapacity {
  const band = AGE_BANDS.find(b => ageMonths < b.maxMonths) ?? AGE_BANDS[AGE_BANDS.length - 1];

  if (parentWeeklyMinutes == null || parentWeeklyMinutes <= 0) {
    return {
      weeklyMinutes: band.weekday * 5 + band.weekend * 2,
      weekdayMinutes: band.weekday,
      weekendDayMinutes: band.weekend,
      source: 'age',
    };
  }

  // The parent's weekly total, split across days in the band's
  // weekday/weekend proportion.
  const unit = parentWeeklyMinutes / (band.weekday * 5 + band.weekend * 2);
  return {
    weeklyMinutes: parentWeeklyMinutes,
    weekdayMinutes: Math.round(band.weekday * unit),
    weekendDayMinutes: Math.round(band.weekend * unit),
    source: 'parent',
  };
}

/** How many goals may be active at once: as many minimum doses as fit, 1 to MAX_ACTIVE_GOALS. */
export function maxActiveGoals(capacity: WeeklyCapacity): number {
  return Math.min(MAX_ACTIVE_GOALS, Math.max(1, Math.floor(capacity.weeklyMinutes / LARGEST_MIN_DOSE)));
}

/** Each active goal's share of the week, split evenly. */
export function goalShareMinutes(capacity: WeeklyCapacity, activeGoalCount: number): number {
  return Math.floor(capacity.weeklyMinutes / Math.max(1, activeGoalCount));
}

/**
 * How many minutes a week a cycle for this goal should add up to: 70–100% of
 * its share, and never below the area's minimum dose. When the share itself
 * is below the minimum, min > max — fitActiveGoals exists to prevent that.
 */
export function cycleMinuteBounds(area: FindingArea, shareMinutes: number): { min: number; max: number } {
  return { min: Math.max(MIN_WEEKLY_DOSE[area], Math.ceil(shareMinutes * 0.7)), max: shareMinutes };
}

/**
 * Settles which goals are active, keeping the model's order as priority:
 * at most maxActiveGoals, at least one, and few enough that every active
 * goal's even share still reaches its own area's minimum dose. Goals that
 * don't make it become "upcoming"; achieved/retired goals pass through.
 */
export function fitActiveGoals<T extends { area: FindingArea; status: string }>(goals: T[], capacity: WeeklyCapacity): T[] {
  const limit = maxActiveGoals(capacity);
  const wanted = goals.filter(g => g.status === 'active');
  // Nothing marked active — promote the first open goal rather than leave the child with nothing to do.
  const candidates = wanted.length ? wanted : goals.filter(g => g.status === 'upcoming').slice(0, 1);

  let active = candidates.slice(0, limit);
  while (active.length > 1 && active.some(g => goalShareMinutes(capacity, active.length) < MIN_WEEKLY_DOSE[g.area])) {
    active = active.slice(0, -1);
  }

  const activeSet = new Set(active);
  return goals.map(g => {
    if (activeSet.has(g)) return g.status === 'active' ? g : { ...g, status: 'active' };
    if (g.status === 'active') return { ...g, status: 'upcoming' };
    return g;
  });
}
