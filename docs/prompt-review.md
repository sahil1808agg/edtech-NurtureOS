# Prompt review tracker

One row per prompt in `src/server/prompts/`. Update this file whenever a prompt is reviewed, changed, or its model changes.

Models are as set in `.env.local`. `goals`, `cycle` and `goal_suggestions` have their own settings; there's no fallback to `plan` any more (spec 14).

## Status

| # | Prompt | Model | Status | Version | Commit |
|---|---|---|---|---|---|
| 1 | `chat_generic_agent` | mistralai/ministral-3b-2512 | ✅ Done (2026-12-31); v4 = product facts updated for spec 13 ; v5 = product facts (one child per chat) | v5 | `d7cb4c4` |
| 2 | `chat_orchestrator` | google/gemma-4-26b-a4b-it | ✅ Done (reviewed by Sahil); v11 = product facts updated for spec 13 ; v12 = other children answered from product facts, not the profile agent | v12 | — |
| 3 | `goal_suggestions` | deepseek/deepseek-v4.1-flash-1214, thinking low | ✅ Done (2027-01-01), eval 5/5 | v2 | `1d6e2e6` |
| 4 | `goals` | deepseek/deepseek-v4.1-flash-1214, thinking high (own settings since 2027-01-01) | ✅ Done (2027-01-01) — chosen goals only (spec 13, `29f2db4`); v10 matches plans to goals by number; v11 home/outside mix per goal (spec 13 §7), eval 7/7 | v11 | `7c21f88` |
| 5 | `cycle` | deepseek/deepseek-v4.1-flash-1214, thinking high (own settings since 2027-01-01) | 🔍 In review (2027-01-01) — v5: outside activities any frequency/day, own hard rules, child's name not he/she, parent's words as data. Model compared (1017 / 1214 / Muse Ember 1.1): 1214 best after a poor cycle, cheapest. Open: bank growth, eval (cycle-end job built) | v5 | `7c21f88` |
| 6 | `analyse` | deepseek/deepseek-v4.1-flash-1214 (since 2027-01-02, Sahil) | ✅ Done (2027-01-02) — v4: writes for the parent (findings publish with no review gate; the old prompt said "for educator review, not softly"), reads skill names, subject (from the stored extraction), printed grade and level name instead of skill ids and bare scores, term guidance, strength ≥0.75 / growth <0.5 in the latest term, blank/unreadable values left out, own hard rules (no senIndicators), at most 2 per area and 10 in all (also enforced in code), no child/report ids. Not run on a real report yet; no eval (Sahil: later) — not committed | v4 | |
| 7 | `chat_planning_agent` | deepseek/deepseek-v4.1-flash-1214, thinking high (since 2027-01-02) | ✅ Done (2027-01-02) — v15: findings removed from its context, today's date + age added, name not he/she, nearby fallback offered as a suggestion (never "added"), changing a goal warns its cycle stops and it starts fresh, "new plan" when every goal has a cycle → says when each ends, typed checkpoint answers → points to the buttons, drop_goal told to use the goal id. eval:planning-tools 15/15 ×2. Models compared ×2 on eval:planning-tools: 1017 30/30, 1214 30/30, MiMo v2.6 Flash 30/30, Qwen4 35B 29/30, Mistral 5 Nano ≥28/30, Inkling 2 Mini 28/30 — moved to 1214 — not committed | v15 | |
| 8 | `chat_profile_agent` | qwen/qwen4-35b-a3b (own settings since 2027-01-02) | ✅ Done (2027-01-02) — family roster removed (other children handled by the orchestrator from product facts), today's date + age added, full-date rule for DOB, board mapping (ICSE→CISCE, Cambridge→CAIE…), grade kept as the school names it, says what a change affects; smoke-tested 7/7 + orchestrator 3/3. Model compared on 11 cases ×2: Gemma 20/22, Qwen4 35B 21/22 (misses were asking on "moved up a grade"), Nova Micro 17/22 (invented birth dates, ICSE→IB) — moved to Qwen. No eval yet — not committed | v6 | |
| 9 | `chat_report_agent` | meta/muse-ember | ⏳ Pending | v2 | |
| 10 | `extract` | meta/muse-ember-1.1 (since 2027-01-02) | 🔍 In review (2027-01-02) — model: compared on the published reports against their stored extractions; Muse Ember 1.1 matched 99% of values on report 1 like the current Ember (41s vs 30s), ScaleDown Extract returned nothing from PDFs — moved to Ember 1.1 (Sahil). Prompt v4: own hard rules (copy exactly, never reword/soften/translate), pages count from 1 (+ code shifts 0-based output), termIndex defined + termLabel, confidence defined, original language, unreadable → null. Scales, a scale per table and unsure cells → spec 15 (awaiting approval). Not yet run on a real report — not committed | v4 | |
| 11 | `normalise` | meta/muse-ember | ✅ Done (2027-01-02) — v2: labels numbered with subject + section (job keys by all three), own rules, one answer per label, prefer the exact-idea skill, match when a skill clearly covers a label, other languages fall back to the general language skill (Sahil), no stretching onto unrelated skills. Skill list: 16 skills + 18 aliases added (PE, social-emotional, science, music, drama, reading phonics), 4 misplaced aliases moved off dance (skill-ontology-gaps-proposal.json). Unmatched on 5 published reports: 19% → 5% (attendance + a few real gaps). Model wobble between runs remains. Muse Ember 1.1 compared: about the same matching, no bad stretches, about twice as slow — stays on Muse Ember | v2 | |
| 12 | `corroborate` | qwen/qwen4-35b-a3b (since 2027-01-02, Sahil) | ✅ Done (2027-01-02) — v2: one call per report (findings numbered, answers matched by number) instead of one per finding; told each finding's kind and area; clear rules for supports / contradicts / not mentioned, including mixed comments (supports the main point + a next step = corroborated; conflicting only when the main point is contradicted about the same skill); shortest exact quote; own rules. Code: uses the whitespace- and case-tolerant verifyQuote (conflicting now needs a quote too); a failed call keeps findings as not mentioned instead of dropping them; conflicting findings are kept on record but hidden from the parent (findings message, report page, Report & plan tab, finding page; ops still see them). Compared on 5 published reports (67 findings): Muse Ember 27–29 corroborated / 2–3 conflicting, Qwen4 35B 28–30 / 1–2 (fastest, 63–70s), DeepSeek 1214 26 / 4 (slowest, 105s); every quote real for all three → Qwen. No eval — not committed | v2 | |
| 13 | `schedule` | — | 🗑 Removed 2027-01-02 with old-style plans (spec 14) | — | |
| 14 | `checkin` | — | 🗑 Retired 2027-01-02 — never ran (nothing queued it, 0 check-in rows), built on old plans, and its 4 rules needed no model; the cycle-end checkpoint covers it for goals | — | not committed |
| 15 | `plan` | — | 🗑 Removed 2027-01-02 with old-style plans (spec 14); its data was deleted with Sahil's approval | — | |
| — | `nurtureos-facts` (shared block) | used by orchestrator + generic agent | ✅ Covered through #1 and #2 | — | — |

## Open follow-ups

From reviews already done:

- **generic agent** — write binary eval cases: safety/escalation path, age advice vs comparison, no invented child details, misrouted question fallback. (Sahil to draft.)
- **goal suggestions** — eval showed the same 4 areas almost every time (reading, maths, social-emotional, sport; never arts, music, dance or communication). Fix: ask for variety across areas.
- **goal suggestions** — swap the "Swim confidently in deep water" sample for an arts one; the age-4 Mumbai case suggested swimming unprompted.
- **goal suggestions** — a few suggestions were shorter than 6 months (e.g. "Ride a bicycle safely with confidence"). Needs an eval check for the timeframe.
- ~~**goal suggestions** — `goals.ts` still allows a `3_months` horizon~~ — dropped in goals v8 + migration 0028.
- **deployment** — add `LLM_GOAL_SUGGESTIONS_PROVIDER`, `LLM_MODEL_GOAL_SUGGESTIONS`, `LLM_THINKING_GOAL_SUGGESTIONS` and `LLM_GOALS_PROVIDER`, `LLM_MODEL_GOALS`, `LLM_THINKING_GOALS` and `LLM_CYCLE_PROVIDER`, `LLM_MODEL_CYCLE`, `LLM_THINKING_CYCLE`, and `LLM_CHAT_PROFILE_AGENT_PROVIDER`, `LLM_MODEL_CHAT_PROFILE_AGENT` on the deployment platform, and set `LLM_MODEL_CHAT_PLANNING_AGENT=deepseek/deepseek-v4.1-flash-1214` , `LLM_MODEL_EXTRACT=meta/muse-ember-1.1`, `LLM_MODEL_ANALYSE=deepseek/deepseek-v4.1-flash-1214` and `LLM_MODEL_CORROBORATE=qwen/qwen4-35b-a3b` there.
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
- **cleanup** — spec 14 left the empty `plans`, `plan_activities`, `checkins` tables, the old-plan columns of `plan_activity_days` and `children.plan_error`; drop them in a migration once spec 14 has shipped.
- **versions** — `.env.local` pins `PROMPT_VERSION_*` for extract/normalise/analyse/corroborate and the four chat prompts to old numbers (e.g. the orchestrator at 1, code says 11), so the logs and observability show the wrong prompt versions. Remove those lines unless a pin is intended.
- **profile agent** — turn the smoke test into an eval (`eval:profile`): DOB from a full date, partial date → asks, ICSE → CISCE, grade kept as given, location, "add my son" → no tool, "list my children" → orchestrator answers without an agent.
- **models** — Gemma 4 26B is still the orchestrator's model and the chat-wide default (`LLM_MODEL_CHAT`). Compare alternatives (e.g. Qwen4 35B) on the routing eval before dropping it.
- **extract** — only `IB_OPCE` exists in the `scales` table, so non-IB reports fail `UNKNOWN_SCALE`. Spec 15 drafted: new scales, a scale per table, unsure cells kept but unscored.
- **extract** — skip health, attendance and personal details in extraction (review point 2). Later, Sahil's call.
- **extract** — no eval; needs sample report cards per board that Sahil is happy to use.
- **extract** — `report-extract.ts` always sends the stored file as a PDF, but photo reports are stored as JPG/PNG. Send photos as images.
- **normalise** — remaining skill gaps: print concepts (reading left to right), adjectives / descriptive writing, vocabulary in writing, sounds of the language, healthy habits, "how they have grown". Add with the next proposal.
- **normalise** — past reports keep their old (partly wrong) matches until re-analysed; decide whether to re-run normalise on them.
- **normalise** — learn aliases from confident matches, so a school's labels match the same way every time (today skill_aliases is only ever read).
- **normalise** — observations.confidence holds the match confidence when matched and extract's read confidence when not; decide whether to keep both separately.
- **normalise** — model wobble between runs on Muse Ember (e.g. skip counting vs patterns); compare models once the prompt is settled.
- **analyse** — no eval; re-run on the published reports and compare findings side by side when Sahil wants one.
