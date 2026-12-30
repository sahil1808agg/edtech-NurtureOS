# Backlog

Suggestions and known issues not yet scheduled. Each item says where it came from and what it would change. Move an item into a spec when it's picked up.

## Chat in the Slack DM can't answer some everyday questions

**Found 2026-12-30** by asking the real chat pipeline six parent questions for a test child (tunu, `+pilot` account). The Slack Home tab was dropped in favour of parents simply asking (spec 12 §5), so these gaps matter more now.

| Parent asks | Result | Cause |
|---|---|---|
| "What is tunu doing this week?" | ⚠️ Partly | Lists activities with "2× a week" and today's one, but not which day each falls on. |
| "What's planned for Thursday?" | ❌ | Says there is no fixed schedule. CHILD CONTEXT only has today's schedule, though `plan_activity_days` holds every day. |
| "How is tunu doing on her goals so far?" | ❌ | Answers from the school report. Chat isn't given any done/skipped counts. |
| "What did her school report say?" | ✅ | Good summary. The report's date isn't given. |
| "What are her goals?" | ✅ | Good. |
| "Can you stop sending me the morning message?" | ❌ | Invents generic settings advice. A Slack-only parent has no way to turn the morning card off. |

**Status 2026-12-30:** items 1, 2 and 4 done in the orchestrator prompt review (CHILD CONTEXT now has today's date, age and grade, THIS WEEK, per-goal progress and the report date; progress and schedule questions route to planning_agent; questions about NurtureOS route to generic_agent with a HOW NURTUREOS WORKS block). Re-run: this week ✅, Thursday ✅ (4 of 5 runs; one run the orchestrator dropped the agent's correct answer), progress ✅, report ✅, goals ✅, morning message ✅ (correct web Settings answer). Item 3 (turn the morning card off from Slack) is still open.

**Suggested fixes**

1. **This week's schedule in CHILD CONTEXT** (`src/server/chat/context.ts`): Monday to Sunday, each day's activities with done / skipped / to do. No new model calls.
2. **Goal progress in CHILD CONTEXT**: per goal, this cycle's activities done, skipped and scheduled so far ("4 of 9 done, 1 skipped"). Same data as item 1.
3. **Morning card on/off from Slack**, one of:
   - a) a chat tool that turns `daily_push_enabled` on or off when the parent asks in their own words (recommended);
   - b) a typed `morning off` / `morning on` command, listed in *help*, plus a prompt line telling chat to point to it.
4. *(Minor)* Give chat the latest report's date, so "the report from 12 Nov says…" is possible.

**Check after fixing:** ask the same six questions again and compare.

## Worker's database connections drop

**Seen 2026-12-30** in the dev worker log: many `Connection terminated unexpectedly` / `timeout exceeded when trying to connect` errors from pg-boss. Every job still completed on its first attempt, so it looks like idle connections being closed by the Supabase pooler. Worth tuning the pool (idle timeout, keep-alive) so real failures aren't buried in the noise.

## Seen while re-testing chat (2026-12-30)

- **Chat offers things it can't do.** After listing the week it asked "Would you like me to move any of those to a different day?" — no agent can move an activity to another day. Look at this in the planning agent review.
- **Wrong pronoun in activity text.** tunu's activities say "him" ("helps him handle everyday ups and downs"). The goals prompt has no pronoun for the child, so the model guesses. Look at this in the goals prompt review.
- **A heavy Saturday and a misnamed day.** tunu's week puts two outings plus a game on Saturday (about 155 minutes), and "Try-a-new-skill Friday" lands on Sunday. That's the day placement in code (goals/schedule.ts) and the activity title from the goals prompt.
- **Slack replies still run long for report questions** (about 12 lines against the ~6-line guide).

