    # Spec 09 — Long-term goals and short-term cycles

> **Changed by [spec 13](13-chosen-goals-only.md) (2027-01-01):** goals now come only from what the parent chooses. Reports no longer create or change goals, and chat adds or drops goals with `add_goal` / `drop_goal` instead of `update_goals`. Where this spec says otherwise, spec 13 wins.

**Status:** approved 2026-12-13. Goals-first onboarding (suggested + own goals before any report) is spec 10. Build step 1 (migration 0022 + `src/server/db/goals.ts`) done.
Step 2 (goals prompt + `goals.generate` job, create mode) and weekly capacity
(`src/server/goals/capacity.ts`) done; goals eval 8/8 (`npm run eval:goals`).
Step 3 (cycle prompt + `cycles.start` job + code-only schedule) and the core of step 4 (Today and the
Report & plan tab read from cycles; Done / Not today / Remove on goal activities) done. Goals and plan
are offered as buttons in chat and on the Report & plan tab; chat can't start them by typing yet (step 8).
The daily email digest is paused for children on goals until its action links handle goal activities.

Replaces the single "2-week plan" with two layers: **goals** (what the child
works on over months or years, each with a bank of activities) and **cycles**
(what to do for one goal over the next 2–4 weeks, built on how the last cycle
went). Decided with the user in conversation (2026-12-13):

- **Long-term layer is goals with activities**, not a flat activity list. A
  goal ("Read short sentences fluently") holds several activities that serve it.
- **Cycle length varies per goal.** Skill practice like reading or maths can
  show progress in ~2 weeks; something like swimming needs ~1 month. Each goal
  carries its own cycle length.
- **Each cycle is incremental.** The next cycle for a goal is built from the
  goal *and* what actually happened in the previous cycle (done, skipped,
  removed, the parent's comments) — not regenerated from scratch.
- **Plans are only built when the parent asks** (commits `38cafce`, `b85f3ee`).
  This spec keeps that for both steps: building goals **and** starting the next
  cycle are on request only, for now — see the results before spending model
  calls on automation (Decision 1).
- **Size the load to the child's week.** How many goals run at once, and how
  much each cycle asks for, follows from the time the child realistically has
  in a week: not so much they can't keep up, not so little that no progress
  shows (Decision 2, "Weekly capacity" below).

## Why the current model doesn't fit

Today one `plans` row + its `plan_activities` is both the *what* and the *when*:

- `src/server/prompts/plan.ts` writes the activities **and** caps their total
  minutes at one week's budget (`constraints.weeklyMinutes`). The list can
  only hold what fits in a week, so it can't express a longer path.
- `src/server/pipeline/plan-schedule.ts` (`SCHEDULE_DAYS = 14`) repeats that
  same list over 14 days. There is no notion of progress between periods.
- Every change — a new report, removing one activity, "update the plan" —
  regenerates both layers from scratch (`plan.generate` → `plan.schedule`),
  and a new plan has no memory of what the child did in the last one.

## Concepts

| | Goal (long-term) | Cycle (short-term) |
|---|---|---|
| Answers | What is this child working toward, and how? | What do we do for this goal over the next N days? |
| Built from | Findings (strengths, growth areas), saved preferences, age | The goal, its activity bank, the previous cycle's outcome |
| Horizon | 6 months / 1 year / multi-year (3 months dropped in migration 0028) | `cycle_days` of its goal — typically 14 or 30 |
| Holds | Title, area, success signal, activity bank, progress summary | Focus for this cycle, checkpoint, chosen activities + times per week |
| Changes when | Parent asks (new report, preferences, "update goals") | Parent asks for the next cycle once one ends, or adjusts the current one |
| Cost | One larger model call, on request | One small call per goal per cycle, on request, or none (see edge cases) |

**Today** stays one merged daily list: the activities of every goal's active
cycle, spread across days within the weekly time budget.

### Goal

- `title` — plain-language outcome ("Read short sentences fluently").
- `area` — one of `FINDING_AREAS` (`src/lib/finding-areas.ts`), so goals group
  the same way findings do.
- `horizon` — `6_months` | `1_year` | `multi_year` (`3_months` dropped in migration 0028; a stray one from the model is raised to `6_months`).
- `cycle_days` — chosen by the model per goal (allowed: 7–30; guidance: 14 for
  skill practice, 30 for physical/sport/music), editable by the parent.
- `success_signal` — what progress looks like, concrete enough to check at a
  cycle's end ("reads 10 sight words without help").
- `source` — the finding(s) it addresses and/or the preference it comes from.
  A preference-only goal (e.g. swimming, with no finding behind it) is allowed.
- `status` — `active` | `upcoming` | `achieved` | `retired`. `upcoming` lets a
  multi-year path sequence goals instead of running everything at once —
  how many are `active` is set by weekly capacity (below).
- `progress_summary` — short running summary, rewritten each cycle.

### Goal activity (the bank)

Same shape as today's activity (title, instructions, steps, materials,
estimated_minutes, kind home/resource/local, resource / local place), plus:

- `level` — rough progression stage (1 = starting point), so later cycles can
  move to harder activities.
- `status` — `active` | `removed`. Removing an activity removes it from the
  bank and future days; it still goes to `removed_activities` (migration 0019)
  so it is never suggested again.

### Cycle

- `cycle_no`, `start_date`, `end_date` — the cycle's last day, inclusive
  (`start_date + goal.cycle_days - 1`). A cycle has ended once today is after
  `end_date`.
- `focus` — what this cycle concentrates on ("blends at the start of words").
- `checkpoint` — how the parent can tell, at the end, whether it worked.
- Chosen activities with `times_per_week`.
- `outcome` (filled at the end): done/skipped counts per activity (from
  `plan_activity_days`), removals, parent comments, checkpoint answer if given.
- `status` — `active` | `completed`.

## Data model (new migration, 0022)

```
child_goals        id, family_id, child_id, title, area, horizon, cycle_days,
                   success_signal, source_finding_ids uuid[], source_preference text,
                   status, progress_summary, position, goal_set_id, created_at, updated_at
goal_sets          id, family_id, child_id, model_deployment, prompt_version, created_at
                   -- one per "build/update goals" run; replaces plans as the audit unit
goal_activities    id, goal_id, family_id, child_id, title, instructions, steps text[], materials text[],
                   estimated_minutes, kind, resource_id, local_query, local_place jsonb, level, status, created_at
goal_cycles        id, goal_id, family_id, child_id, cycle_no, start_date, end_date,
                   focus, checkpoint, status, outcome jsonb, model_deployment, prompt_version,
                   created_at, completed_at, unique (goal_id, cycle_no), one active cycle per goal
cycle_activities   id, cycle_id, goal_activity_id, family_id, times_per_week
plan_activity_days -- kept; a row now points at EITHER an old plan activity (plan_id + activity_id)
                   -- OR a goal activity (goal_activity_id + cycle_id), enforced by a check
family_constraints.weekly_minutes -- now nullable, no default; null = not set by the parent
```

RLS: family read, service-role writes — same pattern as `plan_activity_days`.
As built in `supabase/migrations/0022_goals_and_cycles.sql`; db helpers in
`src/server/db/goals.ts`.
`plans` / `plan_activities` stay for existing data (see Migration below) and
are no longer written once a child has goals.

## Flows

### 1. Build goals (on request)

Triggered by "Create a plan" (renamed "Set up goals") or a chat request.
New prompt `src/server/prompts/goals.ts` replaces `plan.ts` for this step:

- Input: active findings (with areas), saved preferences, child age, location
  flag, removed activities, resources.
- Output: goals (with horizon, cycle_days, success_signal, status
  active/upcoming), each with 2–4 bank activities at increasing levels.
- **No weekly-minutes cap on the bank** — the budget applies to cycles, not
  goals. How many goals may be `active` is computed in code from weekly
  capacity (below) and passed in as `maxActiveGoals`; the model picks which
  ones, and marks the rest `upcoming`.
- Cycle 1 is **not** started here (changed 2026-12-13): the goals summary in
  chat and the Report & plan tab offer "Build a plan", which runs flow 2 on
  request.

### 2. Start a cycle (per goal)

New prompt `src/server/prompts/cycle.ts`, one call that can cover several goals
starting the same day (keeps first setup to two calls total):

- Input: goal, its bank, previous cycle's `outcome` (none for cycle 1), the
  share of the weekly budget available to this goal.
- Output: `focus`, `checkpoint`, chosen bank activities + `times_per_week`,
  and optionally one new bank activity if the bank has nothing at the right
  level.
- Then the day schedule is rebuilt for the coming days (flow 3).

### 3. Schedule days

`plan-schedule.ts` generalises from "one plan, 14 days" to "every active
cycle, rolling window": schedule from today to the earliest cycle end (max
30 days), honouring each activity's `times_per_week`, the weekly budget,
weekend-only outings, 1–3 activities a day. Re-run whenever a cycle starts or
an activity is removed. Built entirely in code (`src/server/goals/schedule.ts`,
`src/server/db/goal-schedule.ts`) — no model call: the cycle already says how
often each activity happens. A session is squeezed onto a day over its minutes
only when no day in that week has room, rather than dropped.

### 4. Cycle ends (per goal, staggered) — no model call

> **Revised 2027-01-01** (decided with Sahil): the next cycle starts
> automatically, and the checkpoint is asked on the cycle's last day with
> Yes / Partly / Not yet buttons, so the answer can shape the next cycle.
> This replaces "Next cycle (on request)" below and decision 1's "cycles
> only on request" for every cycle after the first. The first cycle is
> still started by the parent ("Build a plan").

A daily job, `cycles.end` (07:00 IST, before the 07:30 Slack morning card),
all in code:

1. **Last day (`end_date` = today): ask the checkpoint.** Post one message per
   ending cycle in the app chat and, for a Slack family, the DM: "Last day of
   this Reading cycle (focus: …). Does Aarav …?" with **Yes / Partly / Not yet**
   buttons. Optional to answer. The answer is saved on the cycle
   (`goal_cycles.checkpoint_answer`) and the buttons go; asked once per cycle
   (`checkpoint_asked_at`).
2. **Day after (`end_date` < today): close it.** Mark the cycle `completed`
   with `outcome`: per activity, sessions scheduled / done / skipped from
   `plan_activity_days`; removed activities; the checkpoint answer.
3. **Start the next cycle.** Queue `cycles.start` for just those goals (not
   goals whose first cycle the parent hasn't asked for). Flow 2 runs with the
   recorded outcome: harder, easier, or the same focus. One message per
   child: what each finished cycle came to ("8 of 10 sessions done"), then
   the new cycles' summary, in the app and, for a Slack family, the DM.
4. A retired or dropped goal's cycle is already closed (`drop_goal`), so it's
   never restarted. A failed `cycles.start` leaves the goal without a running
   cycle; the parent can still tap "Build a plan".

Out of scope for now: suggesting a goal is achieved when the success signal
looks met, and `progress_summary`.

### 5. Parent changes

- **Remove an activity** → bank activity `removed`, future days dropped,
  schedule refilled from the same goal's bank in code. No model call, no
  rebuild (replaces today's full regeneration in
  `request-plan-regeneration.ts`).
- **Save a preference** → saved only (as now). Used the next time goals are
  updated or a cycle starts.
- **New report / "update goals"** → flow 1 in *update* mode: the model gets
  the existing goals and their progress and returns keep / modify / add /
  retire per goal, instead of replacing everything. Progress history and
  running cycles of kept goals survive.
- **Edit a goal** (cycle length, horizon, pause) → direct edit, no model call.

## Weekly capacity

Computed in code (`src/server/goals/capacity.ts`), not left to the model, so
the load is predictable and testable.

**Weekly time.** `family_constraints.weekly_minutes` when the parent has set
it. Nothing in the app sets it today, so the current default (60 min/week —
under 10 minutes a day) is replaced by an age-based estimate of home-learning
time on top of school:

| Age | Per weekday | Per weekend day | Week |
|---|---|---|---|
| 3–5 | 15 min | 20 min | ~115 min |
| 6–8 | 20 min | 30 min | ~160 min |
| 9–12 | 30 min | 40 min | ~230 min |
| 13+ | 40 min | 50 min | ~300 min |

The parent can change it in chat ("we only have 15 minutes on weekdays"),
saved to `weekly_minutes`.

**Outings don't come out of this budget.** A swimming class or library visit
(kind `local`) is up to one weekend slot per week, counted separately —
otherwise a single 60-minute class would use up the whole week's home time.

**Minimum effective dose per goal** — below this, a cycle is too thin to show
progress:

| Goal area | Minimum per week |
|---|---|
| Reading & writing, maths, communication, additional languages | 3 sessions × 10 min |
| Social & emotional, arts | 2 sessions × 10 min |
| Music & movement / sport | 2 sessions × 15 min, or 1 outing |

**Sizing rule.**
- `maxActiveGoals` = how many goals' minimum doses fit in the weekly time,
  capped at 4 (more parallel goals dilutes attention), at least 1.
- Each cycle's activities total **70–100% of the goal's share** of the weekly
  time — never more (overload), never below the minimum dose (no gains).
  Shares are split evenly across active goals unless the parent prioritises
  one.
- No day over its per-day time from the table above; 1–3 activities a day
  (as now).
- Checked in code after the cycle call: a cycle outside these bounds is
  trimmed or topped up from the same goal's bank, not sent back to the model.

## Chat

- CHILD CONTEXT (`src/server/chat/context.ts`) swaps "Current plan" for a
  compact goals block: each active goal with area, current cycle focus, days
  left, and done/skipped so far — plus SCHEDULED FOR TODAY as now. Bank
  activities are not listed in full (token cost); the planning agent can look
  them up via a tool.
- Planning agent tools: `regenerate_plan` → `update_goals`; new
  `edit_goal`, `adjust_cycle` (swap an activity, change times per week),
  `get_goal_details`. `edit_plan_activity` keeps working on bank activities.
- Planning-tool eval and plan-quality eval are rewritten for goals/cycles.

## UI

- **Report & plan tab** → **Goals**: grouped by area; each goal shows title,
  horizon, progress summary, current cycle (focus, dates, progress bar of
  sessions done), and its activities. Upcoming and achieved goals collapsed
  below.
- **Today** — unchanged for the parent: one merged list, done / not today /
  remove.
- Copy saying "Your 2-week plan" goes; plan length is per goal now.

## Migration of existing plans

Existing approved plans keep working (Today, plan tab) until the parent sets
up goals; nothing is converted automatically, to avoid a model call per
child. Once a child has goals, the old plan is hidden. (Alternative in
Decision 3.)

## Edge cases

- **Nothing done in a cycle** → when the parent asks for the next cycle,
  don't call the model; repeat the cycle with the same focus and say so.
  Two empty cycles in a row → suggest pausing the goal.
- **Budget too small for all goals** → `maxActiveGoals` limits how many are
  active; the rest are `upcoming`.
- **Parent lowers weekly time mid-cycle** → running cycles are trimmed in
  code to fit; if a goal falls below its minimum dose, suggest pausing it
  rather than keeping a cycle too thin to help.
- **Staggered cycle ends** → schedule is a rolling window, rebuilt per cycle
  start; days already done are never rewritten.
- **Bank exhausted at the right level** → the cycle call may add one activity.
- **Removed activities** never reappear in a bank (existing
  `removed_activities` list).
- **No location** → no `local` activities (as now).
- **Findings conflict with a running goal after a new report** → handled by
  update mode (modify/retire), never silently dropped mid-cycle.
- **Consent** — `assertConsent(..., 'plan_generation')` guards goal building
  and cycle starts, same as `requestPlanRegeneration` today.

## Decisions

1. **Cycles only on request** (decided 2026-12-13). The first cycle too: after
   goals are set, the parent is prompted to "Build a plan". Cycle end is
   recorded and announced in code; the next cycle's model call only runs when
   the parent asks. Revisit automatic starts once results are in.
2. **Active goals and cycle load: sized to the child's week** (decided
   2026-12-13) — see "Weekly capacity". The age table and minimum doses are
   starting values to tune after real use.
3. **No "upcoming" goals** (decided 2026-12-13, replaces the `upcoming`
   status described above): a list of long-term goals that also had "coming
   up later" ones read as two kinds of goal. Only as many goals as fit the
   week are set, all active; developing areas that don't fit get no goal yet
   (named in chat and on the Report & plan tab) and come back when a goal is
   achieved or the parent asks. Adding a requested goal at the limit retires
   the least important existing one. Migration 0023 retired goals already
   saved as upcoming.

Still open:

4. **Existing plans:** leave them until the parent sets up goals
   (recommended), or convert each existing activity into a one-activity goal
   in code (no model call, but thin goals).
5. **Checkpoint question at cycle end:** ask the parent in chat (recommended,
   optional to answer), or judge progress only from done/skipped counts.

## Build order

1. Migration 0022 + db helpers (`src/server/db/goals.ts`).
2. `goals.ts` prompt + `goals.generate` job (flow 1, create mode) + eval.
3. `cycle.ts` prompt + `cycle.start` job (flow 2) + rolling schedule (flow 3).
4. Goals tab UI; Today reads from cycles.
5. Weekly capacity (`capacity.ts`, with unit tests) — needed by steps 2–3,
   so built alongside them.
6. ✅ (2027-01-02) Cycle-end job (flow 4, no model call) + chat message + "start next cycle"
   request path.
7. Remove/edit flows (flow 5), update mode for goals.
8. Chat context + planning agent tools + eval rewrite.
9. Hide old plans for children with goals.
