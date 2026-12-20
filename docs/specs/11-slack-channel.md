# Spec 11 — Parents on Slack

**Status:** approved and built 2026-12-20. Migration 0026 written, **not applied yet**. Unit tests in `src/server/channels/slack/slack.test.ts`. End-to-end test against a real Slack app still to do (§8).

Changes from the draft, made while building:
- **No queue for inbound messages.** The Slack routes acknowledge first, then run the turn with Next's `after()`. That is the same web process that runs in-app chat, so the worker's connection pool isn't touched.
- **Job results are delivered directly** from `postJobResult` / `postChatUpdate` (`deliverIfSlack`) rather than through a `slack.deliver` queue.
- **The morning push is a single run with no retries** (one try per child), not a fan-out.
- **The "no plan yet" nudge goes out on Mondays.**

This spec lets a parent use NurtureOS from Slack as well as from the web app. There are three things they can do:

| | In the app today | On Slack after this spec |
|---|---|---|
| Chat | `/children/[id]/chat` | DM the NurtureOS bot. It is the same orchestrator, tools and background jobs as in-app chat. |
| Today's plan | Today tab, plus the 8am email digest (plan children only) | A **morning card** for each child, with **Done / Not today** buttons. Works for goal children and plan children. |
| School report | Upload in chat | Drop a PDF or photo into the DM. It goes through the same report pipeline. |

Decided with the user (2026-12-20):

- **Slack only for v1.** WhatsApp and Telegram were considered:
  - WhatsApp reaches the most Indian parents, but needs Meta verification and paid templates for the morning push.
  - Telegram is easy, but fewer parents use it.

  Slack was chosen because it needs no approvals, is free, can push at any time and has native buttons. The audience is **pilot parents who already use Slack**.
- **One NurtureOS Slack app, installed in our own workspace.** Pilot parents are invited there. Distributing the app to other workspaces (OAuth install) is deferred.
- **The core is independent of channel.** `channel_links` has a `channel` column, chat runs through a shared `runChatTurn()`, and formatting is per channel. That way WhatsApp or Telegram can be added later as an adapter.
- **Families with several children:** messages go to the parent's **active child**. Typing `switch` or a child's first name changes it. The morning card is sent **once per child**.
- **Slack messages are not shown in the in-app thread**, and app messages are not replayed to Slack. Both share one `conversations` row but are filtered by `messages.channel`.

## Journey

```
Parent DMs the NurtureOS bot (first time)
  → bot: "Connect your NurtureOS account" [Connect]  → APP_URL/connect/slack?token=…
       signed in? → "Link Slack user @priya to your account?" [Link]
       not signed in → /signin?next=… → back to confirm
  → bot: "Connected ✅ You're chatting about Aarav. Type 'switch' to change child."
  → chat normally (same next-step buttons as the app: Set goals / Upload report / Build a plan)
  ··· every morning 7:30 IST: "Today for Aarav" card → [Done] [Not today] per activity
  ··· drop a PDF → "Looking at this report now…" → updated in place when analysis finishes
```

## 1. Data (migration 0026)

```
channel_links    id, profile_id, family_id, channel ('slack'),
                 external_team_id, external_user_id, dm_channel_id,
                 active_child_id (nullable), daily_push_enabled (default true),
                 linked_at
                 unique (channel, external_team_id, external_user_id)
                 unique (channel, profile_id)          -- one Slack identity per parent
channel_events   event_id (pk), received_at            -- dedupes Slack retries
messages.channel       text not null default 'app' check (channel in ('app','slack'))
messages.external_ref  jsonb                           -- {"channel": "D…", "ts": "…"}
```

RLS:
- `channel_links`: family read/write. Parents disconnect from Settings; the link route writes with the service role.
- `channel_events`: no policies (service role only).

## 2. Chat turn, independent of channel

- Move the body of `POST /api/children/[id]/chat/messages` into `src/server/chat/turn.ts`:
  - signature: `runChatTurn({ childId, familyId, profileId, content, since, channel }) → { userMessage, assistantMessage }`
  - the route keeps its cookie auth and calls it.
  - Behavior in the app is unchanged.
- `listMessages(convId, { since, limit, channel })` only replays messages from the same channel. For Slack, `since` = now − 12h (Slack has no "new session" action).
- `attachReportToChat({ childId, familyId, profileId, file, channel })` is extracted from the attachments route: `ingestReport` + user message (`attachmentReportId`) + pending "Looking at this report now…". Both the route and Slack call it.

## 3. Slack adapter: `src/server/channels/slack/`

| File | Does |
|---|---|
| `client.ts` | `fetch` wrapper: `chat.postMessage`, `chat.update`, `conversations.open`, `files.info`, `downloadPrivateFile(url)` (bot token in header) |
| `verify.ts` | `verifySlackRequest(rawBody, headers)`: HMAC-SHA256 `v0:{ts}:{body}` with `SLACK_SIGNING_SECRET`, timing-safe compare, rejects \|now − ts\| > 300s |
| `format.ts` | markdown → mrkdwn (`**b**`→`*b*`, `[t](u)`→`<u\|t>`, `# h`→`*h*`, escape `& < >`); next-step buttons → `actions` block; Today card builder |
| `link-token.ts` | HMAC token `{teamId, userId, dmChannelId, exp}` (30 min), the same pattern as `src/server/email/action-token.ts`, keyed by `SLACK_LINK_TOKEN_SECRET` |

DB helpers are in `src/server/db/channel-links.ts`: `getLinkBySlackUser`, `getLinkForProfile`, `createLink`, `setActiveChild`, `setDailyPush`, `deleteLink`, `listPushableLinks`.

## 4. Inbound

**`POST /api/slack/events`** must answer within Slack's 3-second limit, so it does no model work:
1. Read the raw body and `verifySlackRequest`. Return 401 on failure.
2. If the request is `url_verification`, echo the `challenge`.
3. Only handle `event.type = 'message'` with `channel_type = 'im'`. Ignore messages that have `bot_id` or a `subtype` other than `file_share`.
4. Insert `event_id` into `channel_events`. On conflict (a Slack retry), return 200 and do nothing.
5. `enqueue('slack.inbound', { teamId, userId, dmChannelId, text, files })` and return 200.

**`slack.inbound` job** (`src/server/queue/jobs/slack-inbound.ts`):

| Situation | Reply |
|---|---|
| No `channel_links` row | "Connect your NurtureOS account" with a button to `/connect/slack?token=…` |
| No children in the family | "Add your child in the app first" + link |
| Several children, none active | Child picker buttons |
| Text is `switch`, or matches a child's first name (case-insensitive, the whole message) | `setActiveChild`, then "Now chatting about Meera." |
| Text is `today` | Today card for the active child |
| Message has a file | Over 20MB or not PDF/JPEG/PNG → plain reply. Otherwise download → `File` → `attachReportToChat`. `ConsentError` → "Turn on report analysis in the app first" + link. |
| Anything else | `runChatTurn(channel: 'slack')` → post the reply → save `{channel, ts}` to `messages.external_ref` |

Each reply also posts any next-step buttons (`toolResults.nextStep` / `nextStepPrompt`) as an `actions` block.

**`POST /api/slack/interactions`** (button clicks, form-encoded `payload`):
- Verify the signature. Resolve the link for `payload.user.id`. Unknown user → ephemeral "Connect first".
- `activity_done` / `activity_skip`, value `{childId, kind: 'plan'|'goal', id}`:
  - Check that the child belongs to the link's family.
  - Call `setActivityDayStatus` or `setGoalActivityDayStatus`, with the same "not on today's list" handling as `api/email/activity-action`.
  - Swap that activity's buttons for "✅ Done" / "⏭ Skipped" via `response_url`. This is done inline because it's a quick DB write.
- `pick_child`, `next_step` (e.g. Build a plan, Upload report): enqueue `slack.inbound` with the equivalent text or action.

## 5. Job results reach Slack

`postJobResult` (`src/server/chat/background-jobs.ts`) and `postChatUpdate` (`src/server/chat/pipeline-updates.ts`) already update the pending message. When that message has `channel = 'slack'`, they also `enqueue('slack.deliver', { messageId })`. That job:
- calls `chat.update` on `external_ref.ts`, so the placeholder turns into the result
- calls `chat.postMessage` if there's no ts
- posts next-step buttons as a follow-up message.

## 6. Morning card

- `boss.schedule('slack.daily-push', SLACK_DAILY_PUSH_CRON || '30 7 * * *', {}, { tz: 'Asia/Kolkata' })`.
- The handler goes through `listPushableLinks()`. For each child in the family it enqueues `slack.push-one { linkId, childId, day }` with `singletonKey = slack-push:<linkId>:<childId>:<day>`.
- `slack.push-one`:
  - `getScheduleForDay(childId, day)`. This covers goal children too, unlike the email digest.
  - **Activities today:** the card has a header "Today for Aarav", one section per activity (title, duration, short how-to), `[Done] [Not today]` buttons, and an "Open in app" link.
  - **Nothing scheduled today:** nothing is sent.
  - **No goals or plan yet:** a single nudge using `chatNextStep`, at most once every 7 days (checked against the last nudge message).
- `scripts/slack-push-now.ts` runs the push straight away for testing.

## 7. App UI

- **`/connect/slack?token=…`**
  - Signed in: shows the Slack user and a **Link** button → `POST /api/channels/slack/link`. That route verifies the token, upserts the link, sets `active_child_id` if there's one child, and DMs "Connected ✅".
  - A Slack user already linked to another profile → an error message.
- **`/settings`** (new, linked from the header), **Connected apps** section:
  - Slack: connected or not, **Open in Slack** (`slack://app?team=…&id=SLACK_APP_ID`), the daily card toggle, **Disconnect**.
  - Not connected: steps to follow ("Open NurtureOS in Slack and send any message").

## 8. Setup

- `docs/slack/app-manifest.yml`: create the app with **From a manifest**, install it to the workspace, then copy the Bot token and Signing secret into `.env.local`.
- Local dev: tunnel `next dev` (`cloudflared tunnel --url http://localhost:3000`) and put the tunnel URL into the manifest's request URLs. Run `npm run worker`.

## Edge cases

- **Slack retries** (`X-Slack-Retry-Num`): deduped by `event_id`.
- **The bot's own messages:** ignored (`bot_id`).
- **A child is deleted:** `active_child_id` is set to null (FK `on delete set null`), so the next message shows the picker.
- **A parent links a second Slack account:** `unique(channel, profile_id)`. The new link replaces the old one after confirmation.
- **A button on yesterday's card:** acts on today, and says "isn't on today's list" if it isn't. Same as the email links.
- **Long replies:** split at 3,000 characters per section block.
- **Slack rate limit:** about 1 message/second per channel. The push fans out one job per child, so it stays well under the limit.

## Out of scope (v1)

- WhatsApp and Telegram adapters.
- A push time per parent.
- Showing Slack messages in the app thread.
- Distributing the app to other workspaces.
- Removing an activity from Slack (Done / Not today only).
