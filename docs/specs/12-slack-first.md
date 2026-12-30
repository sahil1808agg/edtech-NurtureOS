# Spec 12 — Slack-first

**Status:** approved 2026-12-30. Step 1 (accounts + welcome) and step 2 (forms) built; step 3 (Home tab) next.

Spec 11 let a parent who already has a web account use NurtureOS from Slack. This spec makes Slack the way a parent **starts** with NurtureOS and uses it every day. They never have to open the website.

| Step | Today | After this spec |
|---|---|---|
| Create an account | `/signup` on the web, then the "Connect" link | First DM to the bot creates it |
| Add a child (and consent) | `/children/new` | **Add a child** form in Slack |
| Set goals | `/children/[id]/goals/setup` | **Choose goals** form in Slack |
| See goals, plan, reports, settings | Web pages | The bot's **Home tab** |
| Chat, morning card, report upload | Already in Slack (spec 11) | Unchanged |

Decided with the user (2026-12-30):

- **Accounts are created automatically from Slack, and the parent's Slack email is stored.** The first DM creates a Supabase auth user using the parent's Slack email (already confirmed, no password), plus a family, a profile and a `channel_links` row. If they ever sign in on the web with that email (magic link), they land in the same account.
- **The website stays, as an optional extra.** No parent page is removed. The `/connect/slack` flow keeps working for parents who signed up on the web first.
- **Adding a child and setting goals happen in Slack forms (modals),** not in a question-by-question conversation.

## Journey

```
Parent opens the NurtureOS bot in Slack (first time)
  → app_home_opened or first DM → account created silently
  → DM: "Hi Priya 👋 I'm NurtureOS…"  [Add your child]
  → Add a child form: name, date of birth, class, board, area (optional), consent ☑
  → DM: "Aarav's added. Finding goals that suit a Class 3 CBSE child…"
  ··· goal-suggestions.generate finishes
  → DM: "Here are some goals for Aarav" [Choose goals]
  → Choose goals form: suggested goals as checkboxes, plus up to 3 of their own
  → DM: "Building Aarav's goals…" → goals.generate → the usual chat result + next step
  ··· from then on: chat, morning card, reports (spec 11); Home tab shows everything
```

## 1. Accounts from Slack

**When:** the first `message.im` or `app_home_opened` event from a Slack user with no `channel_links` row.

`ensureSlackAccount(teamId, userId, dmChannelId)` in `src/server/channels/slack/account.ts`:

1. `users.info(userId)` gets `real_name` and `profile.email`. This needs the `users:read` and `users:read.email` scopes.
2. Look up the auth user by that email (`auth.admin.listUsers` filtered by email, or a `get_user_id_by_email` RPC).
   - **Found, already has a profile:** this parent signed up on the web. Link the Slack user to that profile (a `channel_links` insert) and DM "Connected to your existing NurtureOS account ✅". No connect link is needed, because a confirmed Slack email is the same proof the magic link gives.
   - **Not found:** `auth.admin.createUser({ email, email_confirm: true, user_metadata: { full_name, source: 'slack' } })`, then `create_family_account(user.id, real_name)`, then insert `channel_links`.
3. **No email on the Slack profile** (rare, but some workspaces hide it): create the auth user with a placeholder email `slack-<team>-<user>@users.nurtureos.invalid`. The Home tab then shows "Add your email to use NurtureOS on the web" (out of scope to build, this is just the copy).

**Two events at once:** `app_home_opened` and a DM can arrive together. Guard with `unique(channel, external_team_id, external_user_id)` on `channel_links` (already exists), insert with `on conflict do nothing`, and re-read. If creating the auth user fails because the email already exists, fall through to the "found" branch.

`sendConnectPrompt` in `inbound.ts` is replaced by `ensureSlackAccount` followed by the welcome message (§2). `/connect/slack` stays for parents who started on the web, but the bot no longer sends that link.

**Migration 0027:** `profiles.source text not null default 'web' check (source in ('web','slack'))`, used for reporting only. No other schema change.

## 2. Welcome and empty states

| State | What the bot sends |
|---|---|
| New account, no children | "Hi Priya 👋 I'm NurtureOS. I help you set goals for your child and plan small things to do together each day. First, tell me about your child." **[Add your child]** |
| Child, no goals | "Let's set some goals for Aarav." **[Choose goals]** (opens §4; asks for suggestions first if there are none) |
| Free text before any child exists | The same welcome again, not a chat turn. The orchestrator needs a child. |

## 3. Add a child form

Opened with `views.open(trigger_id)` from the **[Add your child]** button or the Home tab. `callback_id: add_child`. Typing `add child` replies with that button, because a typed message has no `trigger_id` to open a form with.

| Field | Block | Rules (same as `POST /api/children`) |
|---|---|---|
| First name | `plain_text_input` | required |
| Date of birth | `datepicker` | required, not in the future |
| Class / grade | `plain_text_input`, hint "EYP3, Grade 1, Year 2…" — free text like the web form, so IB and Cambridge grades fit (decided 2026-12-30) | required |
| School board | `static_select` (IB, CBSE, CAIE, CISCE, State, Not sure) | optional |
| Area | `external_select`, with options from the same Places autocomplete as `LocationAutocomplete` | optional, used for nearby resources |
| Consent | `checkboxes` (optional to Slack, so an unticked box gets our message rather than Slack's "required"), one option: "I am this child's parent or guardian, and I consent to NurtureOS analysing their school reports and making plans for them." | **required** |

**On submit** (`view_submission`):
- Validate. Errors come back as `response_action: "errors"`, which Slack shows next to the field.
- Then run the same insert and `grant_child_consent` as `POST /api/children`, with `p_method: 'parent_slack_form'`.
  - Move that logic into `src/server/children/create.ts`, shared by the route and Slack.
  - It keeps the rollback: if the consent fails, the child is deleted.
- Set `active_child_id` to the new child, close the form, DM "Aarav's added ✅", and call `requestGoalSuggestions(childId)`.

**Area:** `external_select` needs the manifest's `interactivity.message_menu_options_url` pointing at a new `POST /api/slack/options` route. That route is signature-checked like the others, calls Places autocomplete and resolves `place_id` → lat/lng on submit.

## 4. Choose goals form

- **When suggestions are ready:** `goal-suggestions.generate` only saves them, so it now calls `notifySuggestionsIfSlack` (`channels/slack/deliver.ts`). For a Slack-linked family whose child has no goals, that posts "Here are some goals for Aarav" **[Choose goals]**. If the job gives up, the same button comes with "I couldn't suggest goals just now, but you can write your own".
- **Opened from:** that button, "Let's set some goals" (sent when an existing web account with a goal-less child is linked), or the Home tab. Chat's "Set goals" next step stays conversational — its examples are typed prompts, not a button. `callback_id: choose_goals`, with `private_metadata` set to `{ childId }`.

| Field | Block |
|---|---|
| Suggested goals | `checkboxes`, one per suggestion (title plus a one-line description), all unticked |
| Your own goals | 3 optional `plain_text_input`s, each up to 120 characters |
| Footer | `context`: "Pick up to 8. You can change these later by chatting." |

**On submit:**
- Same rules as `parseChosen` in `/api/children/[id]/goals`: at least 1, at most 8, titles up to 120 characters. Pull `parseChosen` into `src/server/goals/chosen.ts`.
- Then `setChosenGoalsFromChat` (`chat/actions.ts`): `requestGoalsGeneration(childId, { chosenGoals })` plus the parent's picks and a "working on it" placeholder in the child's thread, posted to the DM. goals.generate replaces the placeholder with the goals, as for chat's other goal buttons. If a child already has goals, the form isn't opened: the parent is told to ask in chat instead.

**No suggestions yet** (the parent opened the form early): open a form with only the "own goals" fields, plus a line saying "Suggestions are still coming. You'll get a message when they're ready."

## 5. Home tab

Published with `views.publish(user_id)` on `app_home_opened`, and again after anything that changes it (child added, goals set, plan built, activity marked done). `publishHome(link)` is in `src/server/channels/slack/home.ts`.

```
NurtureOS                                        [Add a child]
Talking about: Aarav ▾  (static_select, sets active_child_id)
─────────────
Today                   card from buildTodayCard (Done / Not today)
Goals                   each goal: title, progress "3 of 5 this cycle"
This week               Mon–Sun, activity titles per day
Recent report           latest report: date, top 3 findings, "Ask me about it" button → DM
─────────────
Settings                Morning card ☑ (daily_push_enabled)
                        "Use NurtureOS on the web" → APP_URL/signin (magic link to their email)
```

- Children with no goals show the **[Choose goals]** empty state.
- Children with no children at all see the §2 welcome.
- **Size:** keep under Slack's 100-block limit by capping at 8 goals, 7 days and 3 findings.

## 4a. Upload report form

Added 2026-12-30 at the user's request: chat's **Upload report** button opens a form instead of asking for the file in the DM.

- `callback_id: upload_report`, with `private_metadata` set to `{ childId }`. The interactions route opens it straight from the click (the 3s `trigger_id`), after checking that the child is in the parent's family.
- One `file_input` (PDF, JPG, JPEG or PNG, `max_files: 1`), with the hint "A PDF, or a clear JPEG or PNG photo. Up to 20MB."
- **On submit:** a missing file, the wrong type or a file over 20MB is a field error. Otherwise the form closes and `handleReportFile` (`inbound.ts`) takes it from there, exactly as for a report dropped into the DM. Its "reading…" placeholder and the pipeline's updates appear in the DM.
- Dropping a file into the DM keeps working.

## 6. Slack app changes (`docs/slack/app-manifest.yml`)

```yaml
features:
  app_home:
    home_tab_enabled: true
    messages_tab_enabled: true
oauth_config:
  scopes:
    bot: [chat:write, im:history, im:read, im:write, files:read, users:read, users:read.email]
settings:
  event_subscriptions:
    bot_events: [message.im, app_home_opened]
  interactivity:
    message_menu_options_url: https://YOUR_APP_URL/api/slack/options
```

After the manifest is updated, the app must be **reinstalled** to the workspace for the new scopes to take effect. The bot token stays the same.

## 7. Code changes

| File | Change |
|---|---|
| `src/server/channels/slack/account.ts` | new: `ensureSlackAccount` |
| `src/server/channels/slack/home.ts` | new: `publishHome` |
| `src/server/channels/slack/modals.ts` | new: add-child and choose-goals views and their submit handlers |
| `src/server/channels/slack/inbound.ts` | connect prompt → account + welcome, `add child` command, button → `views.open` |
| `src/app/api/slack/events/route.ts` | handle `app_home_opened` |
| `src/app/api/slack/interactions/route.ts` | handle `view_submission`. Errors must be returned **synchronously** within 3s, so validation runs before `after()` |
| `src/app/api/slack/options/route.ts` | new: Places options for the Area field |
| `src/server/channels/slack/client.ts` | `usersInfo`, `viewsOpen`, `viewsPublish`; `files.info` sent form-encoded (read methods ignore JSON bodies) |
| `src/server/children/create.ts` | new: shared add-child + consent (used by `/api/children` too) |
| `src/server/goals/chosen.ts` | new: shared `parseChosen` |
| `src/server/places/autocomplete.ts` | new: Places autocomplete + details, shared by `/api/places/*` and `/api/slack/options` |
| `src/server/queue/jobs/goal-suggestions-generate.ts` | DM a Slack parent when suggestions are ready or have failed |
| `supabase/migrations/0027_slack_accounts.sql` | `profiles.source`, `auth_user_id_by_email` |

## Edge cases

- **The Slack email belongs to an `is_ops` profile:** don't auto-link. DM "This Slack account matches a staff account. Ask an admin to link it."
- **A parent leaves the workspace:** nothing happens automatically. The link stays, and pushes to their DM fail. Treat Slack's `user_not_found` / `channel_not_found` errors on push as a signal to set `daily_push_enabled = false`.
- **A form is submitted twice** (double click): the child insert is idempotent for 60s on (family, first name, dob). Return the existing child.
- **The consent box isn't ticked:** a field error, "We need your consent to analyse reports for this child." Nothing is saved.
- **The goals form is opened for a child from another family** (a tampered `private_metadata`): check that the child belongs to the link's family, otherwise close the form with an error.
- **Slack's `trigger_id` expires after 3s:** open forms straight from the interactions route, before `after()`.

## Out of scope

- Removing parent web pages.
- Editing a child's details from Slack (only adding).
- Editing goals one by one from the form. Chat already handles "change Aarav's goals".
- Adding an email later for parents who had none on their Slack profile.
- Distributing the app to other workspaces.

## Testing

- **Unit:** `ensureSlackAccount` (new user / existing web user / no email / race), form validation, `parseChosen` (moved), Home view builder (block count).
- **Manual, against the real Slack app:**
  1. A new Slack user sends a DM, gets the welcome, adds a child (including the consent error), chooses goals, then sees the Home tab.
  2. An existing web user sends a DM and is linked to their existing account.
