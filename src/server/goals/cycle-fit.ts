/**
 * Keeps a cycle's activities inside its weekly-time bounds
 * (capacity.ts cycleMinuteBounds) after the model has chosen them — trimmed
 * when there's too much, topped up from the same goal's bank when there's
 * too little — rather than sending it back to the model. See
 * docs/specs/09-goals-and-cycles.md, "Sizing rule".
 *
 * Only home activities count against the bounds: an outing (kind "local")
 * has its own weekend slot, at most once a week.
 */

export interface BankActivity {
  id: string;
  kind: string;
  level: number;
  estimatedMinutes: number | null;
}

export interface CycleSelection {
  activityId: string;
  timesPerWeek: number;
}

/** Minutes assumed for an activity with no estimate. */
export const DEFAULT_ACTIVITY_MINUTES = 15;
const MAX_TIMES_PER_WEEK = 5;

const minutesOf = (a: BankActivity) => a.estimatedMinutes ?? DEFAULT_ACTIVITY_MINUTES;

export function homeMinutesPerWeek(selection: CycleSelection[], bank: BankActivity[]): number {
  const byId = new Map(bank.map(a => [a.id, a]));
  return selection.reduce((sum, s) => {
    const a = byId.get(s.activityId);
    return a && a.kind !== 'local' ? sum + minutesOf(a) * s.timesPerWeek : sum;
  }, 0);
}

export function fitCycle(selection: CycleSelection[], bank: BankActivity[], bounds: { min: number; max: number }): CycleSelection[] {
  const byId = new Map(bank.map(a => [a.id, a]));

  // Only the goal's own activities, once each, at a sane frequency.
  const seen = new Set<string>();
  let fitted: CycleSelection[] = [];
  for (const s of selection) {
    const a = byId.get(s.activityId);
    if (!a || seen.has(a.id)) continue;
    seen.add(a.id);
    const times = a.kind === 'local' ? 1 : Math.min(MAX_TIMES_PER_WEEK, Math.max(1, Math.round(s.timesPerWeek)));
    fitted.push({ activityId: a.id, timesPerWeek: times });
  }

  const homeBank = bank.filter(a => a.kind !== 'local').sort((a, b) => a.level - b.level);
  if (!fitted.some(s => byId.get(s.activityId)!.kind !== 'local') && homeBank.length) {
    fitted.push({ activityId: homeBank[0].id, timesPerWeek: 1 });
  }
  if (homeBank.length === 0) return fitted;

  const minutes = () => homeMinutesPerWeek(fitted, bank);
  const home = () => fitted.filter(s => byId.get(s.activityId)!.kind !== 'local');

  // Too much: fewer repeats of the most repeated, then drop the costliest
  // activity — but always keep one.
  while (minutes() > bounds.max) {
    const repeated = home().filter(s => s.timesPerWeek > 1).sort((a, b) => b.timesPerWeek - a.timesPerWeek)[0];
    if (repeated) {
      repeated.timesPerWeek -= 1;
      continue;
    }
    if (home().length <= 1) break;
    const costliest = home().sort((a, b) => minutesOf(byId.get(b.activityId)!) - minutesOf(byId.get(a.activityId)!))[0];
    fitted = fitted.filter(s => s !== costliest);
  }

  // Too little: repeat the cheapest chosen activity more, then add the next
  // bank activity — as long as it stays within max.
  while (minutes() < bounds.min) {
    const cheapest = home()
      .filter(s => s.timesPerWeek < MAX_TIMES_PER_WEEK && minutes() + minutesOf(byId.get(s.activityId)!) <= bounds.max)
      .sort((a, b) => minutesOf(byId.get(a.activityId)!) - minutesOf(byId.get(b.activityId)!))[0];
    if (cheapest) {
      cheapest.timesPerWeek += 1;
      continue;
    }
    const next = homeBank.find(a => !fitted.some(s => s.activityId === a.id) && minutes() + minutesOf(a) <= bounds.max);
    if (!next) break;
    fitted.push({ activityId: next.id, timesPerWeek: 1 });
  }

  // Variety: a single home activity done several times a week hands one of
  // those sessions to the goal's next home activity, as long as the week
  // still fits — the same activity every session gets dull for a child.
  const homeNow = home();
  if (homeNow.length === 1 && homeNow[0].timesPerWeek >= 2) {
    const only = homeNow[0];
    const level = byId.get(only.activityId)!.level;
    const next = homeBank.find(a => a.id !== only.activityId && a.level > level) ?? homeBank.find(a => a.id !== only.activityId);
    if (next && minutes() - minutesOf(byId.get(only.activityId)!) + minutesOf(next) <= bounds.max) {
      only.timesPerWeek -= 1;
      fitted.push({ activityId: next.id, timesPerWeek: 1 });
    }
  }

  return fitted;
}

/** At most this many outings a week across all goals — one per weekend day. */
export const MAX_OUTINGS_PER_WEEK = 2;

/**
 * Settles outings across all the goals starting cycles together, after
 * fitCycle: a goal whose bank has an outing gets it once a week (a real
 * place adds something home practice can't — the model sometimes skips it
 * because it sits at a higher level), but never more than
 * MAX_OUTINGS_PER_WEEK in total, first goals first. Home activities are
 * untouched. Input and output are in goal priority order.
 */
export function balanceOutings(
  goals: Array<{ bank: BankActivity[]; selection: CycleSelection[] }>,
  maxOutings = MAX_OUTINGS_PER_WEEK,
): CycleSelection[][] {
  let used = 0;
  return goals.map(({ bank, selection }) => {
    const byId = new Map(bank.map(a => [a.id, a]));
    const home = selection.filter(s => byId.get(s.activityId)?.kind !== 'local');
    const chosen = selection.find(s => byId.get(s.activityId)?.kind === 'local');
    const outing = chosen ?? (bank.find(a => a.kind === 'local') ? { activityId: bank.find(a => a.kind === 'local')!.id, timesPerWeek: 1 } : null);
    if (!outing || used >= maxOutings) return home;
    used += 1;
    return [...home, { activityId: outing.activityId, timesPerWeek: 1 }];
  });
}
