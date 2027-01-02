import { DEFAULT_ACTIVITY_MINUTES } from './cycle-fit.js';

/**
 * Day-by-day schedule for a child's running cycles — flow 3 of
 * docs/specs/09-goals-and-cycles.md. Done in code, not by the model: each
 * cycle already says how many times a week each activity happens, so
 * placing them on days is arithmetic. Rolling: it schedules from `fromDate`
 * to each cycle's own end, and is re-run when a cycle starts or an activity
 * is removed, around days already marked done or skipped (`existing`).
 *
 * Rules: sessions of one activity spread through each week; never the same
 * activity twice on a day; at most MAX_PER_DAY activities a day; home
 * activities within the day's minutes where any day has room (a session is
 * only squeezed onto a full day rather than dropped); outside activities
 * (kind "local": a class, practice or outing) on any day, at most
 * MAX_OUTSIDE_PER_DAY a day, and they don't use the day's home minutes.
 */

export const MAX_PER_DAY = 3;
/** A class, practice or outing takes the family out of the house — one a day. */
export const MAX_OUTSIDE_PER_DAY = 1;

export interface ScheduleCycle {
  cycleId: string;
  /** Last day of the cycle, inclusive. */
  endDate: string;
  activities: Array<{ goalActivityId: string; kind: string; estimatedMinutes: number | null; timesPerWeek: number }>;
}

export interface ScheduledDay {
  cycleId: string;
  goalActivityId: string;
  day: string;
}

export interface DayMinutes {
  weekdayMinutes: number;
  weekendDayMinutes: number;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function isWeekend(iso: string): boolean {
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return wd === 0 || wd === 6;
}

interface DayLoad {
  count: number;
  outside: number;
  minutes: number;
  activityIds: Set<string>;
}

export function scheduleCycles(
  cycles: ScheduleCycle[],
  fromDate: string,
  dayMinutes: DayMinutes,
  /** Rows kept as they are (done or skipped days) — they count toward each day's load. */
  existing: Array<{ goalActivityId: string; day: string; estimatedMinutes: number | null; kind: string }> = [],
): ScheduledDay[] {
  const lastDay = cycles.reduce((max, c) => (c.endDate > max ? c.endDate : max), fromDate);
  const load = new Map<string, DayLoad>();
  const loadOf = (day: string) => {
    let l = load.get(day);
    if (!l) load.set(day, (l = { count: 0, outside: 0, minutes: 0, activityIds: new Set() }));
    return l;
  };
  for (const e of existing) {
    const l = loadOf(e.day);
    l.count += 1;
    if (e.kind !== 'local') l.minutes += e.estimatedMinutes ?? DEFAULT_ACTIVITY_MINUTES;
    else l.outside += 1;
    l.activityIds.add(e.goalActivityId);
  }
  // Sessions already kept count toward that week's target for their activity.
  const keptByActivityDay = existing.map(e => ({ id: e.goalActivityId, day: e.day }));

  const out: ScheduledDay[] = [];
  const budget = (day: string) => (isWeekend(day) ? dayMinutes.weekendDayMinutes : dayMinutes.weekdayMinutes);

  for (let weekStart = fromDate; weekStart <= lastDay; weekStart = addDays(weekStart, 7)) {
    const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).filter(d => d <= lastDay);

    // Every session wanted this week, most constrained first: outside
    // activities (one a day), then the most repeated activities (hardest to spread).
    const sessions: Array<{ cycleId: string; act: ScheduleCycle['activities'][number]; days: string[]; k: number; n: number }> = [];
    for (const cycle of cycles) {
      const days = weekDays.filter(d => d <= cycle.endDate);
      if (days.length === 0) continue;
      for (const act of cycle.activities) {
        const wanted = Math.round((act.timesPerWeek * days.length) / 7);
        const kept = keptByActivityDay.filter(x => x.id === act.goalActivityId && days.includes(x.day)).length;
        const n = Math.max(0, wanted - kept);
        for (let k = 0; k < n; k++) sessions.push({ cycleId: cycle.cycleId, act, days, k, n });
      }
    }
    sessions.sort(
      (a, b) =>
        Number(b.act.kind === 'local') - Number(a.act.kind === 'local') ||
        b.act.timesPerWeek - a.act.timesPerWeek ||
        (b.act.estimatedMinutes ?? 0) - (a.act.estimatedMinutes ?? 0),
    );
    // Each activity's place in that order, to stagger where its sessions start.
    const order = [...new Set(sessions.map(s => s.act.goalActivityId))];

    for (const s of sessions) {
      const cost = s.act.kind === 'local' ? 0 : s.act.estimatedMinutes ?? DEFAULT_ACTIVITY_MINUTES;
      const candidates = s.days.filter(d => {
        const l = loadOf(d);
        return (s.act.kind !== 'local' || l.outside < MAX_OUTSIDE_PER_DAY) && l.count < MAX_PER_DAY && !l.activityIds.has(s.act.goalActivityId);
      });
      if (candidates.length === 0) continue;

      // Aim for an even spread: session k of n sits near position (k+phase)/n
      // of the week, where phase staggers activities — the first starts on
      // the week's first day, the rest are offset through it. With the same
      // spot for every activity, days filled up at the same points: (k+0.5)/n
      // never chose the first day, so a cycle's first day (the day the parent
      // starts) was always empty; k/n piled everything onto the first days.
      // Prefer days with room in their minutes, then the closest to that
      // spot, then the lightest.
      const phase = order.indexOf(s.act.goalActivityId) / order.length;
      const ideal = ((s.k + phase) * s.days.length) / s.n;
      const fits = candidates.filter(d => loadOf(d).minutes + cost <= budget(d));
      const pool = fits.length ? fits : candidates;
      const best = pool.sort(
        (a, b) =>
          Math.abs(s.days.indexOf(a) - ideal) - Math.abs(s.days.indexOf(b) - ideal) ||
          loadOf(a).minutes - loadOf(b).minutes,
      )[0];

      const l = loadOf(best);
      l.count += 1;
      if (s.act.kind === 'local') l.outside += 1;
      l.minutes += cost;
      l.activityIds.add(s.act.goalActivityId);
      out.push({ cycleId: s.cycleId, goalActivityId: s.act.goalActivityId, day: best });
    }
  }

  return out.sort((a, b) => a.day.localeCompare(b.day));
}
