import { describe, it, expect } from 'vitest';
import { scheduleCycles, MAX_PER_DAY, MAX_OUTSIDE_PER_DAY, type ScheduleCycle } from './schedule.js';

// 2026-12-14 is a Monday.
const MONDAY = '2026-12-14';
const minutes = { weekdayMinutes: 20, weekendDayMinutes: 30 };

const reading: ScheduleCycle = {
  cycleId: 'c-read',
  endDate: '2026-12-27', // 14 days
  activities: [
    { goalActivityId: 'r1', kind: 'home', estimatedMinutes: 10, timesPerWeek: 3 },
    { goalActivityId: 'r2', kind: 'home', estimatedMinutes: 10, timesPerWeek: 2 },
  ],
};
const swimming: ScheduleCycle = {
  cycleId: 'c-swim',
  endDate: '2027-01-12', // 30 days
  activities: [
    { goalActivityId: 's1', kind: 'local', estimatedMinutes: 45, timesPerWeek: 1 },
    { goalActivityId: 's2', kind: 'home', estimatedMinutes: 15, timesPerWeek: 2 },
  ],
};

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const count = (rows: { goalActivityId: string; day: string }[], id: string, from: string, to: string) =>
  rows.filter(r => r.goalActivityId === id && r.day >= from && r.day <= to).length;

describe('scheduleCycles', () => {
  const rows = scheduleCycles([reading, swimming], MONDAY, minutes);

  it('gives each activity its times per week', () => {
    expect(count(rows, 'r1', MONDAY, '2026-12-20')).toBe(3);
    expect(count(rows, 'r2', MONDAY, '2026-12-20')).toBe(2);
    expect(count(rows, 'r1', '2026-12-21', '2026-12-27')).toBe(3);
    expect(count(rows, 's2', MONDAY, '2026-12-20')).toBe(2);
  });

  it('keeps each cycle inside its own dates', () => {
    expect(rows.filter(r => r.cycleId === 'c-read').every(r => r.day >= MONDAY && r.day <= '2026-12-27')).toBe(true);
    expect(rows.some(r => r.cycleId === 'c-swim' && r.day > '2026-12-27')).toBe(true);
  });

  it('gives an outside activity its times per week', () => {
    expect(count(rows, 's1', MONDAY, '2026-12-20')).toBe(1);
  });

  it('puts outside activities on any day, at most one a day', () => {
    const football: ScheduleCycle = {
      cycleId: 'c-foot',
      endDate: '2026-12-27',
      activities: [
        { goalActivityId: 'f1', kind: 'local', estimatedMinutes: 60, timesPerWeek: 3 },
        { goalActivityId: 'f2', kind: 'local', estimatedMinutes: 45, timesPerWeek: 2 },
      ],
    };
    const out = scheduleCycles([football, swimming], MONDAY, minutes);
    const week = out.filter(r => r.day <= '2026-12-20' && ['f1', 'f2', 's1'].includes(r.goalActivityId));
    expect(week.length).toBe(6); // 3 + 2 + 1
    expect(week.some(r => ![0, 6].includes(weekday(r.day)))).toBe(true);
    const perDay = new Map<string, number>();
    for (const r of week) perDay.set(r.day, (perDay.get(r.day) ?? 0) + 1);
    expect([...perDay.values()].every(n => n <= MAX_OUTSIDE_PER_DAY)).toBe(true);
  });

  it('never repeats an activity on a day or goes over the daily cap', () => {
    const byDay = new Map<string, string[]>();
    for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r.goalActivityId]);
    for (const ids of byDay.values()) {
      expect(ids.length).toBeLessThanOrEqual(MAX_PER_DAY);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('has something on the first day of each week, the day a cycle starts included', () => {
    const twiceAWeek: ScheduleCycle = {
      cycleId: 'c-two',
      endDate: '2026-12-27',
      activities: [{ goalActivityId: 't1', kind: 'home', estimatedMinutes: 10, timesPerWeek: 2 }],
    };
    const out = scheduleCycles([twiceAWeek], MONDAY, minutes);
    expect(out.some(r => r.day === MONDAY)).toBe(true);
    expect(out.some(r => r.day === '2026-12-21')).toBe(true);
  });

  it('spreads an activity across the week', () => {
    const days = rows.filter(r => r.goalActivityId === 'r1' && r.day <= '2026-12-20').map(r => r.day).sort();
    expect(new Set(days).size).toBe(3);
    expect(days[0] < '2026-12-17' && days[2] > '2026-12-17').toBe(true);
  });

  it('counts kept done/skipped days toward the week and around them', () => {
    const kept = [{ goalActivityId: 'r1', day: MONDAY, estimatedMinutes: 10, kind: 'home' }];
    const again = scheduleCycles([reading], MONDAY, minutes, kept);
    expect(count(again, 'r1', MONDAY, '2026-12-20')).toBe(2);
    expect(again.some(r => r.goalActivityId === 'r1' && r.day === MONDAY)).toBe(false);
  });

  it('scales a short first week down', () => {
    // From Saturday, the first window is a full 7 days but the cycle ends Monday.
    const short: ScheduleCycle = { ...reading, endDate: '2026-12-21' };
    const r = scheduleCycles([short], '2026-12-19', minutes);
    expect(count(r, 'r1', '2026-12-19', '2026-12-21')).toBe(1); // round(3 × 3/7)
  });
});
