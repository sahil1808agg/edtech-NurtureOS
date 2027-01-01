# Spec 13 — Goals only from what the parent chooses

**Status:** approved and built 2027-01-01 (goals prompt v9, eval:goals 6/6). Changes specs 09 (goals and cycles) and 10 (goals first).

## Why

The goals prompt does two jobs: deciding *which* goals a child should have (from report findings, or by reworking the set after a chat request), and turning each goal into something to practise (horizon, cycle length, success signal, activity bank). When the parent has already picked their goals, the first job is wasted: the model rewords the parent's titles and reads about 1,000 words of goal-choosing rules it has to ignore.

From now on, **the parent decides the goals; the model only plans each one.** Reports no longer create or change goals.

## Decisions

| | Before | After |
|---|---|---|
| Where goals come from | Report findings + preferences, chat requests, or the goal setup page | **Only what the parent chooses**: goal setup (web or Slack form), or chat |
| Chat "add a fitness goal" | `update_goals`: the model reworks the whole set, may retire or merge goals, shown as a preview first | `add_goal`: the parent's goal is added as they said it |
| Chat "drop the maths goal" | same `update_goals` call | `drop_goal`: that goal is retired straight away |
| Report findings | Create and change goals | **Only set the starting level** of a chosen goal's activities, when a finding bears on it |
| Goal title and area | Model may reword them | **Kept exactly as chosen**; the model picks an area only when the parent typed a goal without one |

## 1. Goals prompt (`src/server/prompts/goals.ts`, v9)

One job: for each goal given, return its horizon, cycle length, success signal and activity bank.

- **Input:** `goals` (title, area or null), `childAgeMonths`, `grade`, `board`, `city`, `findings` (starting level only), `otherConstraints` (preferences), `existingActivityTitles` (so a new goal's activities don't repeat ones the child already has), `priorFailures`, `resourceCandidates`, `hasLocation`.
- **Output:** one entry per input goal, in the same order: `{ area, horizon, cycleDays, successSignal, sourceFindingIds, activities }`. There's no `title`, because code keeps the parent's title. `existingGoalId`, `retiredGoalIds`, `status` and `sourcePreference` are gone.
- **Removed sections:** "Goals come from both sides of the report", "How many goals", "Updating existing goals", the preference-to-goal rules, and "Wishes about how the child grows". The goal is already decided.
- **Kept:** About the child (grade, board, city), horizon (6 months or more), cycleDays, successSignal (including named competitions: practise in that style, never a rank), the activity bank rules, outings, prior failures, the parent's words treated as data, and the hard rules.
- **Findings:** "When a finding bears on a goal, start level 1 where it says the child is now, and list it in sourceFindingIds; otherwise start at what is typical for the age and grade."

## 2. Pipeline and job

- **`pipeline/goals.ts` `runGoals`:** title, area (when given) and origin come from the input goal; the model's area is used only when the input had none. Horizon repair, cycleDays clamping, level renumbering and outing placement are unchanged.
- **`queue/jobs/goals-generate.ts`:** one mode. It adds the given goals to the child's set. `fitNewGoals` (replacing `fitGoalChanges`) puts existing goals first and never retires one; a new goal that doesn't fit the week isn't saved, and the message names it. Update mode and the proposal preview are removed from this job.
- **`pipeline/request-goals-generation.ts`:** needs `chosenGoals` (at least one). It no longer refuses a child who already has goals, because adding is the point. The "nothing to set goals from" check becomes "no goals given".

## 3. Chat

- **Tools (`chat/tools.ts`, `chat/dispatch.ts`):** `update_goals` is replaced by:
  - **`add_goal { title, area? }`**: the parent's goal in their own words. It queues goals.generate with that one goal. Before queuing, it checks there's room in the week alongside the current goals (`fitNewGoals`); if not, it refuses with the current goals listed, and the agent asks the parent which to drop. (Changed while building: the old `fitGoalChanges` put the model's goals first and retired existing ones over the limit, so adding would have silently dropped a goal.)
  - **`drop_goal { goalId }`**: retires that goal and closes its running cycle, then rebuilds the schedule, exactly as retiring works today. No model call.
  - "Change a goal" means drop plus add, after the agent confirms with the parent.
- **Planning agent template (`chat-planning-agent.md`):** new tool instructions. Goal ids come from Current plan, which already lists each goal.
- **Proposals:** `apply_goal_changes` / `keep_goals` and the preview message are no longer created. The `goal_proposals` table stays and is simply unused. Old pending previews in chat show their buttons, but applying one answers "This preview has expired — ask me again."

## 4. Report flow

- **`queue/jobs/report-analyse.ts`:** the findings message no longer offers "Set long-term goals" or "Update goals from this report".
  - No goals yet: offer **Choose goals**, which opens goal setup in the app or the Choose goals form in Slack.
  - Goals already set: offer only **Build a plan** when a plan is needed, as today.
- **`src/lib/chat-actions.ts`:** `set_goals` becomes "Choose goals" and opens goal setup or the form. `update_goals` is removed.
- **`api/children/[id]/goals/route.ts`:** only the `chosen` body is accepted; the `fromChat` path and the report default are removed. `setGoalsFromChat` is removed from `chat/actions.ts`, and the Slack `set_goals` action opens the Choose goals form (`channels/slack/modals.ts`).
- **`lib/chat-next-step.ts`:** `set_goals` points to goal setup.

## 5. Evals (`npm run eval:goals`)

- **Removed:** cases that build goals from findings or rework a set (goals-001 to 009, parent-ambitions-olympiad and -repeat in update mode).
- **Kept:** chosen-no-report, chosen-with-findings.
- **New chosen cases:**
  - CBSE, Grade 2, Delhi, with findings: activities use Hindi or rupees where they fit, and level 1 follows the finding.
  - A parent-typed Maths Olympiad goal: the title is unchanged, and activities are Olympiad-style.
  - "Be street smart": the title is unchanged.
  - Adding one goal to a child who already has three: no activity title repeats an existing one.
- **Checks:** one result per goal, in order; the titles are exactly the input; the area is as given; the horizon isn't 3 months; 2–4 activities with levels 1..n; outing rules; no blocklisted words.

## 6. Docs

Specs 09 and 10 get a note pointing here. `docs/prompt-review.md` moves goals to v9.

## 7. Home and outside activities (added 2027-01-01, goals v11, cycle v5)

Each goal gets the mix it needs, instead of "at most one outing per goal, once a week, on a weekend".

| | Before | After |
|---|---|---|
| Goal's bank (goals prompt) | At most 1 outing, on 2–3 goals only, at level 1 or 2; `placeOuting` enforced it | Home only, outside only, or both, by what the goal needs; outside activities follow the same levels. No location → all home |
| Cycle (cycle prompt, `fitCycle`) | Outing exactly 1× a week; a home activity always forced in | Outside activities run as often as they really do (1–5×); a cycle can be all outside |
| Across goals | At most 2 outings a week (`balanceOutings`) | No limit |
| Days (`schedule.ts`) | Saturday and Sunday only | Any day, at most one outside session a day (`MAX_OUTSIDE_PER_DAY`) |
| Weekly time | Outside activities not counted | Unchanged: not counted. The home minimum only applies when a cycle has no outside activity; the home maximum always applies |

Nothing but the model's judgment and one-a-day scheduling limits how many outside sessions a child gets. Add a limit back if that proves too much in practice.

The cycle prompt also got its own hard rules (in place of the shared CONSTRAINTS), the child's name and grade (checkpoints say "Does Aarav…", never "he" or "she"), the parent's notes and preferences treated as data, and "make it lighter" spelled out as fewer sessions or the easier activity.

## Edge cases

- **The parent adds a goal that is already on the list:** `add_goal` refuses when the title matches an active goal (ignoring case) and says it's already there.
- **Dropping the last goal:** allowed. The child has no goals, and the next step is "Choose goals".
- **The model returns fewer goals than given:** those missing are dropped and the job posts which ones couldn't be set up, with a "Try again" action. More than given: the extras are ignored, as today.
- **Children with report-made goals today:** nothing is migrated. Their goals stay, and from now on they change only through add_goal and drop_goal.

## Out of scope

- Dropping the `goal_proposals` table (it can be removed later once nothing reads it).
- The old `plan` prompt.
