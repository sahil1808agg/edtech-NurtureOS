# Prompt review tracker

One row per prompt in `src/server/prompts/`. Update this file whenever a prompt is reviewed, changed, or its model changes.

Models are as set in `.env.local`. `goals`, `cycle` and `goal_suggestions` have their own settings (otherwise they fall back to `plan`'s — `STAGE_FALLBACK` in `src/server/llm/client.ts`).

## Status

| # | Prompt | Model | Status | Version | Commit |
|---|---|---|---|---|---|
| 1 | `chat_generic_agent` | mistralai/ministral-3b-2512 | ✅ Done (2026-12-31); v4 = product facts updated for spec 13 | v4 | `d7cb4c4` |
| 2 | `chat_orchestrator` | google/gemma-4-26b-a4b-it | ✅ Done (reviewed by Sahil); v11 = product facts updated for spec 13 | v11 | — |
| 3 | `goal_suggestions` | deepseek/deepseek-v4.1-flash-1214, thinking low | ✅ Done (2027-01-01), eval 5/5 | v2 | `1d6e2e6` |
| 4 | `goals` | deepseek/deepseek-v4.1-flash-1214, thinking high (own settings since 2027-01-01) | ✅ Done (2027-01-01) — chosen goals only (spec 13, `29f2db4`); v10 matches plans to goals by number; v11 home/outside mix per goal (spec 13 §7), eval 7/7 | v11 | `7c21f88` |
| 5 | `cycle` | deepseek/deepseek-v4.1-flash-1214, thinking high (own settings since 2027-01-01) | 🔍 In review (2027-01-01) — v5: outside activities any frequency/day, own hard rules, child's name not he/she, parent's words as data. Model compared (1017 / 1214 / Muse Ember 1.1): 1214 best after a poor cycle, cheapest. Open: bank growth, eval (cycle-end job built) | v5 | `7c21f88` |
| 6 | `analyse` | meta/muse-ember | ⏳ Pending | v3 | |
| 7 | `chat_planning_agent` | deepseek/deepseek-v4.1-flash-1017, thinking high | ⏳ Pending — goal tools changed to add_goal / drop_goal (spec 13) | v13 | |
| 8 | `chat_profile_agent` | google/gemma-4-26b-a4b-it (chat-wide setting) | ⏳ Pending | v5 | |
| 9 | `chat_report_agent` | meta/muse-ember | ⏳ Pending | v2 | |
| 10 | `extract` | meta/muse-ember | ⏳ Pending | v3 | |
| 11 | `normalise` | meta/muse-ember | ⏳ Pending | v1 | |
| 12 | `corroborate` | meta/muse-ember | ⏳ Pending | v1 | |
| 13 | `schedule` | deepseek/deepseek-v4.1-flash-1017, thinking low | ⏳ Pending | v1 | |
| 14 | `checkin` | — | 🗑 Retired 2027-01-02 — never ran (nothing queued it, 0 check-in rows), built on old plans, and its 4 rules needed no model; the cycle-end checkpoint covers it for goals | — | not committed |
| 15 | `plan` | deepseek/deepseek-v4.1-flash-1017, thinking high | ⏸ Skip unless children are still on old-style plans | v7 | |
| — | `nurtureos-facts` (shared block) | used by orchestrator + generic agent | ✅ Covered through #1 and #2 | — | — |

## Open follow-ups

From reviews already done:

- **generic agent** — write binary eval cases: safety/escalation path, age advice vs comparison, no invented child details, misrouted question fallback. (Sahil to draft.)
- **goal suggestions** — eval showed the same 4 areas almost every time (reading, maths, social-emotional, sport; never arts, music, dance or communication). Fix: ask for variety across areas.
- **goal suggestions** — swap the "Swim confidently in deep water" sample for an arts one; the age-4 Mumbai case suggested swimming unprompted.
- **goal suggestions** — a few suggestions were shorter than 6 months (e.g. "Ride a bicycle safely with confidence"). Needs an eval check for the timeframe.
- ~~**goal suggestions** — `goals.ts` still allows a `3_months` horizon~~ — dropped in goals v8 + migration 0028.
- **deployment** — add `LLM_GOAL_SUGGESTIONS_PROVIDER`, `LLM_MODEL_GOAL_SUGGESTIONS`, `LLM_THINKING_GOAL_SUGGESTIONS` and `LLM_GOALS_PROVIDER`, `LLM_MODEL_GOALS`, `LLM_THINKING_GOALS` and `LLM_CYCLE_PROVIDER`, `LLM_MODEL_CYCLE`, `LLM_THINKING_CYCLE` on the deployment platform.
- **models** — goals moved to deepseek-v4.1-flash-1214 on 2027-01-01 (eval 6/6; vs 1017: similar depth, ~⅓ faster, cheaper). 1214 cached input ($0.0006/M) isn't tracked in pricing.ts, so dashboard costs read high.
- **pricing** — `deepseek/deepseek-v4.1-flash-1017` in `src/server/llm/pricing.ts` says $0.02 / $0.20 per 1M; OpenRouter listed $0.04 / $0.30 on 2027-01-01. Confirm and update.
- **goals** — apply `supabase/migrations/0028_drop_3_month_horizon.sql` in Supabase before deploying goals v8.
- **goals** — spec 13 (2027-01-01): goals come only from the parent; the prompt only plans chosen goals. Report-based and update modes removed.
- **chat** — eval the planning agent with add_goal / drop_goal (no room in the week → asks which to drop; change = drop + add after confirming).
- **cleanup** — the `goal_proposals` table is unused since spec 13; drop it in a later migration.
- **cycle** — cycle-end job built 2027-01-02 (`jobs/cycles-end.ts`, daily 07:00 IST): checkpoint with Yes / Partly / Not yet on the last day, cycle closed the next morning, next cycle started automatically. **Apply `supabase/migrations/0029_cycle_checkpoint.sql` before deploying.**
- **cycle** — a goal's activity bank (2–4 activities) never grows, but goals run 6 months+ with a cycle every 14–30 days. Decide how a goal gets new activities once its bank runs out.
- **cycle** — no eval for the cycle prompt; write one (home-only, mixed and all-outside goals, name not pronoun, weekly minutes).
- **outside activities** — no weekly limit on outside sessions across goals (spec 13 §7); add one back if children end up with too many.
