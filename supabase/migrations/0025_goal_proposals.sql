-- Goal changes are previewed before they're saved.
--
-- When a child already has goals, a request to change them (chat, or "Update
-- goals from this report") no longer saves straight away: the goals step's
-- result is stored here as a pending proposal, chat shows what would change,
-- and the parent applies it or keeps their current goals. Applying saves the
-- stored result as it is — no second model call. `snapshot` records the goals
-- it was built on, so a proposal is refused if they've changed since.

create table goal_proposals (
  id               uuid primary key default gen_random_uuid(),
  family_id        uuid not null references families(id) on delete cascade,
  child_id         uuid not null references children(id) on delete cascade,
  -- superseded = a newer proposal for the same child replaced it.
  status           text not null default 'pending'
    check (status in ('pending', 'applied', 'discarded', 'superseded')),
  -- The goals step's tidied output (pipeline/goals.ts GoalsOutput).
  output           jsonb not null,
  parent_request   text,
  snapshot         text not null,
  model_deployment text not null,
  prompt_version   text not null,
  created_at       timestamptz not null default now(),
  decided_at       timestamptz
);
create index on goal_proposals(child_id, status);

-- Written only by the service role (goals job, proposal routes).
alter table goal_proposals enable row level security;
create policy family_read on goal_proposals for select using (family_id = current_family_id() or is_ops());
