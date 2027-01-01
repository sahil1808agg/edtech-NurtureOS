# Prompt review tracker

One row per prompt in `src/server/prompts/`. Update this file whenever a prompt is reviewed, changed, or its model changes.

Models are as set in `.env.local`. `cycle` uses the `plan` stage's settings (`STAGE_FALLBACK` in `src/server/llm/client.ts`); `goals` and `goal_suggestions` have their own.

## Status

| # | Prompt | Model | Status | Version | Commit |
|---|---|---|---|---|---|
| 1 | `chat_generic_agent` | mistralai/ministral-3b-2512 | ✅ Done (2026-12-31); v4 = product facts updated for spec 13 | v4 | `d7cb4c4` |
| 2 | `chat_orchestrator` | google/gemma-4-26b-a4b-it | ✅ Done (reviewed by Sahil); v11 = product facts updated for spec 13 | v11 | — |
| 3 | `goal_suggestions` | deepseek/deepseek-v4.1-flash-1214, thinking low | ✅ Done (2027-01-01), eval 5/5 | v2 | `1d6e2e6` |
| 4 | `goals` | deepseek/deepseek-v4.1-flash-1214, thinking high (own settings since 2027-01-01) | ✅ Done (2027-01-01) — chosen goals only (spec 13, `29f2db4`); v10 matches plans to goals by number, eval 6/6 | v10 | `7e4aa71` |
| 5 | `cycle` | deepseek/deepseek-v4.1-flash-1017, thinking high (plan's settings) | ⏳ Pending | v4 | |
| 6 | `analyse` | meta/muse-ember | ⏳ Pending | v3 | |
| 7 | `chat_planning_agent` | deepseek/deepseek-v4.1-flash-1017, thinking high | ⏳ Pending — goal tools changed to add_goal / drop_goal (spec 13) | v13 | |
| 8 | `chat_profile_agent` | google/gemma-4-26b-a4b-it (chat-wide setting) | ⏳ Pending | v5 | |
| 9 | `chat_report_agent` | meta/muse-ember | ⏳ Pending | v2 | |
| 10 | `extract` | meta/muse-ember | ⏳ Pending | v3 | |
| 11 | `normalise` | meta/muse-ember | ⏳ Pending | v1 | |
| 12 | `corroborate` | meta/muse-ember | ⏳ Pending | v1 | |
| 13 | `schedule` | deepseek/deepseek-v4.1-flash-1017, thinking low | ⏳ Pending | v1 | |
| 14 | `checkin` | gpt-4o-mini | ⏳ Pending | v2 | |
| 15 | `plan` | deepseek/deepseek-v4.1-flash-1017, thinking high | ⏸ Skip unless children are still on old-style plans | v7 | |
| — | `nurtureos-facts` (shared block) | used by orchestrator + generic agent | ✅ Covered through #1 and #2 | — | — |

## Open follow-ups

From reviews already done:

- **generic agent** — write binary eval cases: safety/escalation path, age advice vs comparison, no invented child details, misrouted question fallback. (Sahil to draft.)
- **goal suggestions** — eval showed the same 4 areas almost every time (reading, maths, social-emotional, sport; never arts, music, dance or communication). Fix: ask for variety across areas.
- **goal suggestions** — swap the "Swim confidently in deep water" sample for an arts one; the age-4 Mumbai case suggested swimming unprompted.
- **goal suggestions** — a few suggestions were shorter than 6 months (e.g. "Ride a bicycle safely with confidence"). Needs an eval check for the timeframe.
- ~~**goal suggestions** — `goals.ts` still allows a `3_months` horizon~~ — dropped in goals v8 + migration 0028.
- **deployment** — add `LLM_GOAL_SUGGESTIONS_PROVIDER`, `LLM_MODEL_GOAL_SUGGESTIONS`, `LLM_THINKING_GOAL_SUGGESTIONS` and `LLM_GOALS_PROVIDER`, `LLM_MODEL_GOALS`, `LLM_THINKING_GOALS` on the deployment platform.
- **models** — goals moved to deepseek-v4.1-flash-1214 on 2027-01-01 (eval 6/6; vs 1017: similar depth, ~⅓ faster, cheaper). 1214 cached input ($0.0006/M) isn't tracked in pricing.ts, so dashboard costs read high.
- **pricing** — `deepseek/deepseek-v4.1-flash-1017` in `src/server/llm/pricing.ts` says $0.02 / $0.20 per 1M; OpenRouter listed $0.04 / $0.30 on 2027-01-01. Confirm and update.
- **goals** — apply `supabase/migrations/0028_drop_3_month_horizon.sql` in Supabase before deploying goals v8.
- **goals** — spec 13 (2027-01-01): goals come only from the parent; the prompt only plans chosen goals. Report-based and update modes removed.
- **chat** — eval the planning agent with add_goal / drop_goal (no room in the week → asks which to drop; change = drop + add after confirming).
- **cleanup** — the `goal_proposals` table is unused since spec 13; drop it in a later migration.
