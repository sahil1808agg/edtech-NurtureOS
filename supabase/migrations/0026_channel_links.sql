-- Parents on Slack (docs/specs/11-slack-channel.md).
--
-- channel_links ties a messaging identity (a Slack user in a workspace) to a
-- parent's profile, and remembers which child that parent is chatting about.
-- `channel` leaves room for WhatsApp/Telegram later without a new table.
-- Messages keep one conversation per child; `messages.channel` separates the
-- app thread from the Slack DM so neither replays the other's history.

create table channel_links (
  id                  uuid primary key default gen_random_uuid(),
  profile_id          uuid not null references profiles(id) on delete cascade,
  family_id           uuid not null references families(id) on delete cascade,
  channel             text not null check (channel in ('slack')),
  external_team_id    text not null,
  external_user_id    text not null,
  dm_channel_id       text not null,
  active_child_id     uuid references children(id) on delete set null,
  daily_push_enabled  boolean not null default true,
  linked_at           timestamptz not null default now(),
  unique (channel, external_team_id, external_user_id),
  unique (channel, profile_id)
);
create index on channel_links(family_id);

alter table channel_links enable row level security;
create policy family_read on channel_links for select
  using (family_id = current_family_id() or is_ops());
create policy family_write on channel_links for all
  using (family_id = current_family_id()) with check (family_id = current_family_id());

-- Slack retries an event it didn't see acknowledged in 3s; the events route
-- inserts each event_id here first and drops duplicates. Service role only.
create table channel_events (
  event_id     text primary key,
  received_at  timestamptz not null default now()
);
alter table channel_events enable row level security;

alter table messages
  add column channel text not null default 'app' check (channel in ('app', 'slack')),
  -- Where the message lives on the channel ({"channel": "D…", "ts": "…"}), so a
  -- pending placeholder can be edited in place when its job finishes.
  add column external_ref jsonb;
create index on messages(conversation_id, channel, created_at);
