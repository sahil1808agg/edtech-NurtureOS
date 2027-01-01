# Spec 10 — Goals first

> **Changed by [spec 13](13-chosen-goals-only.md) (2027-01-01):** goals now come only from what the parent chooses. Reports no longer create or change goals, and chat adds or drops goals with `add_goal` / `drop_goal` instead of `update_goals`. Where this spec says otherwise, spec 13 wins.

**Status:** approved and built 2026-12-19 (migration 0024 applied). Evals: `eval:goal-suggestions` 5/5, `eval:goals` 11/11 incl. chosen mode. Builds on spec 09 (goals and cycles).

Changes the parent journey so goals come before reports:

| | Today (spec 09) | After this spec |
|---|---|---|
| First step after adding a child | Upload a report | **Set goals** |
| Where goals come from | Report findings + saved preferences | **Suggested goals typical for the child's age, grade, board and area**, picked by the parent, plus **goals the parent writes** (findings still used when there are any) |
| Building a plan | Needs goals, which need a report | Needs goals only. **The report is optional.** |
| What a report does | Produces findings that goals are built from | Shows **gaps and strengths against each goal**, and the next plan uses them |

Decided with the user (2026-12-19):

- Suggestions come from the model; the parent ticks the ones they want and can **add their own**.
- **Report optional**: a plan can be built from goals alone.
- **…but asked for first** (decided 2026-12-19): a plan is far more useful when it starts at the child's current level, so once goals are set and there's no report, the next step offered is **Upload school report**, with **Build a plan without a report** as the second choice. Once the report is analysed, the findings message shows what it says about each goal and offers **Build a plan**.
- Gaps and strengths are **matched to goals by area, in code**, with no extra model call.
- Report gaps that no goal covers stay as a plain list. **Acting on them is deferred.**

## Journey

```
Add child (name, DOB, grade, board*, location*)      * optional
  → Set goals      /children/[id]/goals/setup
       suggested goals (tick) + your own goals (type)  → "Set these goals"
  → Upload a school report (recommended)
       findings message: what it says about each goal → "Build a plan"
       no report to hand → "Build a plan without a report"
  → Build a plan   (existing "Build a plan" → cycles.start, spec 09 flow 2)
  → Today
  ··· later reports: each goal shows going well / needs work / no evidence
                     → the next plan the parent asks for uses those findings
```

A "Skip for now: upload a report instead" link on setup keeps the report-first route (spec 09 flow 1 from findings) for parents who want it.

## 1. Add child collects the board

- `children/new/page.tsx` gets an optional **School board** select: IB, CBSE, CAIE, CISCE, State board, or "Not sure". The values are the ones allowed by the `children.board` check (migration 0015).
- `POST /api/children` accepts and validates `board` (shared `BOARDS` constant, as used by `PATCH /api/children/[id]`).
- On success it redirects to `/children/[id]/goals/setup` (was `/plan`).

## 2. Goal suggestions

### Data (migration 0024)

```
goal_suggestions   id, family_id, child_id, title, area, reason, position,
                   status ('suggested' | 'chosen' | 'dismissed'), created_at
child_goals.origin text not null default 'report'
                   check (origin in ('typical', 'parent', 'report'))
```

RLS: family read, service-role writes (same as `child_goals`). Existing goals backfill to `'report'`.

### Prompt: `src/server/prompts/goal-suggestions.ts`

- **Input:** `childAgeMonths`, `grade`, `board` (nullable), `area` (city, or null if there's no location), `otherConstraints` (saved preferences), `excludeTitles` (suggestions already shown, so "Suggest different goals" gives new ones).
- **Output:** `{ suggestions: [{ title, area, reason }] }`. There are 3 or 4 suggestions:
  - **`title`**: a long-term outcome (about 6 months to several years) in a parent's words, under 12 words, in the same style as goals (`prompts/goals.ts`).
  - **`area`**: one of `FINDING_AREAS`. Each is in a different area, and at least one is non-academic (social & emotional, movement, arts).
  - **`reason`**: one line on why this goal suits the age and stage ("Children in Grade 1 are usually starting to blend sounds into words").
- **Rules:**
  - Base goals on the child's age, grade, board, location and the parent's preferences (when given).
  - Let the location shape what fits there (a local language, sports popular there, the climate), without naming a venue.
  - **Never** compare this child with others, imply they're behind, or name a condition. This prompt has its own hard rules, not the shared `CONSTRAINTS`, which ban age-typical norms.
  - Honor the saved preferences.
- **Model key `goal_suggestions`** in `llm/client.ts`, on the same tier as `goals` with the same `plan` fallback.

### Job: `goal-suggestions.generate`

- Consent check: `assertConsent(..., 'plan_generation')`.
- One job per child at a time (`singletonKey: suggestions:<childId>`).
- **Queued** the first time setup opens with no suggestions, or when the parent taps "Suggest different goals". On a re-run, old `suggested` rows become `dismissed`.
- **Tidying in code:** unknown areas become `other`, duplicate titles are dropped, and the list is cut to 6.
- **On failure** the setup page shows "We couldn't suggest goals just now", and adding the parent's own goals still works.

## 3. Setup page: `/children/[id]/goals/setup`

- **Heading:** "What would you like {name} to work on?"
- **Suggested goals** are tickable cards showing title, area label and reason. While they generate, the page shows "Finding goals that suit {name}'s age…" and refreshes itself (`AutoRefresh`).
- **Your own goals** is a text input with an "Add" button, so the parent can add several ("Learn to swim", "Speak more Hindi at home"). Each one shows as a ticked card that can be removed.
- **Capacity line:** "Up to N goals fit {name}'s week". N is `maxActiveGoals(weeklyCapacity(age, parentWeeklyMinutes))`. Once N goals are ticked, the remaining unticked cards are disabled with the note "Untick one to choose another".
- **"Set these goals"** (needs at least 1) → `POST /api/children/[id]/goals` with `{ chosen: [{ suggestionId?, title, area? }] }`, then goes to the Report & plan tab, which shows "Setting up goals…" as it does today.
- If the child already has goals, setup redirects to the Report & plan tab.

## 4. Goals job: chosen mode

- `GoalsInput.chosenGoals?: Array<{ title, area: FindingArea | null, origin: 'typical' | 'parent' }>`.
- **Prompt rules when it is given:**
  - Set exactly these goals, one each, in this order.
  - Keep the parent's meaning, tidying the wording only.
  - Fill in area (when null), horizon, cycleDays, successSignal and a 2–4 activity bank.
  - Findings, if there are any, set level 1 of the bank for a goal in their area. With no findings, start at what is typical for the age.
  - Strength/growth goal-selection rules don't apply.
- **`requestGoalsGeneration`:** chosen goals count as something to build from, so no report is needed. The setup button only sets goals the first time, the same as today's 409 when goals exist.
- **`generateGoals`:**
  - passes `chosenGoals` through;
  - saves `origin` (`typical` / `parent`; goals from findings are `report`);
  - marks the picked suggestions `chosen`;
  - still runs `fitActiveGoals` as the backstop, since the page already caps the count.
- **Chat summary** is the same as today, with the "Build a plan" action.

## 5. Journey copy

- **Today tab**, before a plan:
  1. Add your child: done.
  2. Set goals: links to setup.
  3. Build a plan: links to the Report & plan tab.
  4. Try a few activities each day.

  Below the steps: "Upload a school report any time to see how {name} is doing against these goals."
- **Children list** (several children): "no goals yet" / "goals set" / "plan ready".
- **Report & plan tab:**
  - with no goals: shows a "Set goals" link to setup. The old "Set long-term goals" from findings stays only when a published report exists.
  - with goals: shows "Upload a report" as an optional section below the goals.

## 6. Report: gaps and strengths per goal (code only)

`src/server/goals/goal-evidence.ts` is a pure function:

```
goalEvidence(goals: {id, area}[], findings: {id, kind, area, statement}[])
  → { byGoal: Map<goalId, { status, strengths: Finding[], growth: Finding[] }>,
      uncoveredGrowthAreas: FindingArea[] }

status = growth.length ? 'needs_work' : strengths.length ? 'going_well' : 'no_evidence'
```

- **Matching:** findings come from the latest published report (the `getFindingsForChat` set) and are matched to goals by `area`.
- **Several goals in one area** each show the same findings.
- **`uncoveredGrowthAreas`** is growth areas with no goal. It replaces the inline calculation in `plan/page.tsx` and `goals-generate.ts`.
- **Display:** each goal card on the Report & plan tab gets a chip (Going well / Needs work / Not in this report). The chip shows only once a report is published. Under it, each finding statement links to `/findings/[id]`.
- **Uncovered gaps:** "{areas} from the report aren't covered by a goal yet" is text only. Acting on it is deferred.

## 7. The next plan uses the report

- **Input:** `CycleGoalInput.findings: Array<{ kind, statement }>`, the goal's matched findings from `goalEvidence`. It is empty when there's no report.
- **Cycle prompt rule:** "When findings are given, aim this cycle's focus at the growth findings and pick bank activities at that level. Use strengths to stretch."
- **Cost and trigger:** a few hundred tokens per goal, no new call. It applies only when the parent asks for a plan or the next cycle (spec 09 Decision 1 is unchanged).

## Evals (binary)

- **`npm run eval:goal-suggestions`** (new). The cases are age 4 / nursery / IB, age 7 / Grade 2 / CBSE, age 11 / Year 6 / CAIE, and age 6 / no board. Each case passes when:
  - the response has 3 or 4 suggestions;
  - they cover 3 or more distinct areas, all valid codes;
  - at least one is non-academic;
  - every title is 12 words or fewer;
  - no blocklisted words appear (`behind`, `delay`, `disorder`, `ADHD`, `dyslexia`, `peers`, `other children`, `average`).
- **`npm run eval:goals`** (extended). Chosen-mode cases have no findings: 2 suggestions plus 1 parent goal ("learn to swim"). A case passes when:
  - the goal count equals the chosen count;
  - each title keeps its key word (`swim`, …);
  - each bank has 2–4 activities;
  - the swim goal is `music_movement`.

## Edge cases

- **No consent:** the setup page shows the existing consent message, and neither job is queued.
- **Parent ticks nothing and adds nothing:** the button is disabled.
- **More goals chosen than fit:** blocked in the UI. If it gets through, `fitActiveGoals` keeps the first N, and the chat summary says which goals were left out.
- **Report uploaded before goals** (existing users, or "Skip"): spec 09 flow 1 from findings, unchanged.
- **Suggestions job fails:** the parent's own goals still work, and "Try again" re-queues the job.
- **Board unknown:** suggestions use age and grade only.

## Build order

1. Migration 0024 + db helpers; board on Add child.
2. Suggestions prompt + job + eval.
3. Setup page + chosen mode in the goals job + goals eval cases.
4. Journey / Today / children list copy.
5. `goal-evidence.ts` (+ unit tests) + per-goal view on the Report & plan tab.
6. Findings in the cycle prompt.
