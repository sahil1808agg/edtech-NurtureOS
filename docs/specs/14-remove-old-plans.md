# Spec 14 — Remove old-style plans

**Status:** approved and built 2027-01-02. Type check, 166 unit tests and `next build` pass; eval:planning-tools 12/12, eval:goals 7/7, eval:goal-suggestions 5/5. Follows spec 09 (goals and cycles) and spec 13 (chosen goals only).

## Why

Old-style plans (one fortnight of activities built straight from report findings) were replaced by long-term goals and cycles. The old path is still reachable for a child without goals (the Report & plan tab's plan button, chat's `regenerate_plan`, the email "remove activity" link), so a child can still get a plan that bypasses goals entirely. Their data was deleted on 2027-01-02 with Sahil's approval: 2 plans, 14 activities, 28 scheduled days, 0 check-ins. Goals, cycles and removed-activity history were untouched.

From now on there is one way to a plan: **choose goals → Build a plan (cycles)**. A child without goals is sent to Choose goals.

## What goes

### Prompts and model stages
- `prompts/plan.ts`, `prompts/plan-schedule.ts`, `pipeline/plan.ts`, `pipeline/plan-schedule.ts`.
- The `plan` and `schedule` prompt keys (`prompts/version.ts`), model stages (`llm/client.ts`) and observability filter entries.
- `STAGE_FALLBACK` in `llm/client.ts` (goals, cycle and goal suggestions borrowing plan's settings). All three have their own settings now; without them they fall back to their tier default, like every other stage.
- `LLM_PLAN_*`, `LLM_SCHEDULE_*`, `PROMPT_VERSION_PLAN` / `_SCHEDULE` in `.env.example` (and `.env.local`).

### Jobs
- `plan.generate` (`jobs/plan-generate.ts`) and `plan.schedule` (`jobs/plan-schedule.ts`), and their worker registration.
- `plan.daily-digest` (`jobs/daily-digest.ts`), `email/daily-digest-template.ts`, `email/action-token.ts`, `api/email/activity-action`, `api/email/unsubscribe`. The digest only ever covered old plans (it was paused for children on goals) and email has no other use; parents get the daily card on Slack. `email/resend.ts` stays, unused, for a future email.

### Server
- `pipeline/request-plan-regeneration.ts`.
- From `db/plans.ts`: everything about plans (`getCurrentPlan`, `maybeQueuePlanGeneration`, `getNextCycleNo`, `createPlan`, plan-activity edit/update, `hasPlanCreatedSince`, `setPlanError`, `approvePlanDirectly`, `finalizeApprovedPlan`, `savePlanActivities`, `getTargetFindings` if nothing else uses it). **Kept:** `getChild`, `ageMonthsFromDob`, family constraints and interests, weekly minutes, resource candidates, removed activities. `FamilyConstraints` and `Resource` move out of `prompts/plan.ts` (to `db/plans.ts`).
- From `db/schedule.ts`: the old-plan schedule (`createScheduleForPlan`, the plan branch of `getScheduleForDay`, `setActivityDayStatus`, `getPlanScheduleByActivity`). `getScheduleForDay` returns only goal schedules.

### Chat
- Tools `regenerate_plan` and `edit_plan_activity` (both act on old plan activities). Goal activities are changed through the Today buttons and `/api/goal-activities`, as today.
- The planning agent template's old-plan instructions (regenerate_plan, "the plan is the full two-week set", saving a preference "feeds every future regenerate_plan").
- The old-plan branch of the chat context (`chat/context.ts`): Current plan always comes from goals.
- Its eval cases: `eval:plan-quality`, `eval:local-mix` and `eval:venue` test the old plan prompt and are removed. `eval:planning-tools` loses its `regenerate_plan` / `edit_plan_activity` cases (kept if any case is left, else removed).

### App
- `app/plans/[id]` (plan page), `app/review/plan/[id]` and `api/review/plan/[id]/decision` (ops plan review), the plan section of `app/review/page.tsx`.
- `api/children/[id]/plan` and `RequestPlan.tsx`.
- `api/plan-activities/[id]`; `TodayActivityActions` keeps only the goal path (`source` prop goes).
- The Report & plan tab (`children/[id]/plan/page.tsx`) keeps reports, findings, goals and the cycle plan; its old-plan section, `planInFlight` and plan error go. `journey.ts` and the home page lose `plans`, `shownPlan`, `planReady` (from old plans) and `planError`; "plan ready" means a goal has a running cycle, as it already does for children on goals.
- Slack `today.ts` loses its plan branch.

## Found while building

- **The email digest was still scheduled.** pg-boss keeps schedules in the database, so removing the job alone would leave it creating a `plan.daily-digest` job every morning with no worker. The worker now unschedules it at start-up.
- **Publishing findings started an old plan.** The ops review decision route (`api/review/[id]/decision`) queued `plan.generate` whenever findings were published. Removed.
- **Spec 13 leftovers.** The Report & plan tab still offered "Set goals from the report" (it posted to `/goals` with no chosen goals, which now fails), and Today told parents they could set goals from the report's findings. Both removed. `eval:planning-tools` still expected `update_goals`; rewritten for `add_goal` / `drop_goal` on the goals fixture.
- **The observability stage filter** never listed goals, goal suggestions or cycle; added.
- **`eval:goals` noRankInSignal** flagged "score" in a football signal ("before trying to score"); it now looks for test and exam wording only.

## What stays
- The database tables (`plans`, `plan_activities`, `checkins`, the old-plan columns of `plan_activity_days`, `children.plan_error`). They're empty now; dropping them needs a migration and is a follow-up once this has shipped.
- Everything about reports, findings, goals, cycles, Today and Slack.

## Tests and checks
- Type check, all unit tests, `eval:goals`, `eval:goal-suggestions` still pass.
- Grep: no remaining reference to `plan.generate`, `regenerate_plan`, `edit_plan_activity`, `getCurrentPlan`, `prompts/plan`, `daily-digest`.
- The build (`next build`) passes, since pages and routes are removed.

## Out of scope
- Dropping the empty tables and columns (follow-up migration).
- Renaming `db/plans.ts` (it keeps child and family helpers) and the "Report & plan" tab.
