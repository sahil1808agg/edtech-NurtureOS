// Plain calendar dates (YYYY-MM-DD) compared against the server's UTC date —
// the convention plan_activity_days and snoozed_until already use; no
// timezone concept exists anywhere in this schema. Kept apart from
// schedule.ts so the goals modules can use them without importing it.

export function todayISODate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(isoDate: string, n: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
