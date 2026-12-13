-- Long-term goals and short-term cycles — docs/specs/09-goals-and-cycles.md.
--
-- A plan used to be one list of activities sized to a single week and
-- repeated over 14 days. It now splits in two:
--   child_goals + goal_activities — what the child works toward over months
--     or years, each goal with a bank of activities at increasing levels.
--   goal_cycles + cycle_activities — what to do for one goal over its next
--     cycle_days (7–30, per goal), built on how the previous cycle went.
-- plans / plan_activities stay for existing data and are no longer written
-- for a child once they have goals.

-- One row per "set up goals" / "update goals" run — the audit unit, the way
-- a plans row was for a plan.
create table goal_sets (
  id               uuid primary key default gen_random_uuid(),
  family_id        uuid not null references families(id) on delete cascade,
  child_id         uuid not null references children(id) on delete cascade,
  mode             text not null check (mode in ('create', 'update')),
  model_deployment text not null,
  prompt_version   text not null,
  created_at       timestamptz not null default now()
);
create index on goal_sets(child_id, created_at desc);

create table child_goals (
  id                 uuid primary key default gen_random_uuid(),
  family_id          uuid not null references families(id) on delete cascade,
  child_id           uuid not null references children(id) on delete cascade,
  goal_set_id        uuid not null references goal_sets(id) on delete cascade,
  title              text not null,
  -- Same values as findings.area (migration 0021, src/lib/finding-areas.ts).
  area               text not null
    check (area in ('reading_writing','maths','communication','social_emotional','arts','music_movement','additional_languages','other')),
  horizon            text not null check (horizon in ('3_months', '6_months', '1_year', 'multi_year')),
  cycle_days         int  not null check (cycle_days between 7 and 30),
  success_signal     text not null,
  -- No FK on an array; a finding deleted later just leaves a dangling id,
  -- which readers skip. A preference-only goal has none.
  source_finding_ids uuid[] not null default '{}',
  source_preference  text,
  status             text not null default 'active'
    check (status in ('active', 'upcoming', 'achieved', 'retired')),
  progress_summary   text,
  position           int  not null check (position >= 1),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index on child_goals(child_id, status);

create table goal_activities (
  id                uuid primary key default gen_random_uuid(),
  goal_id           uuid not null references child_goals(id) on delete cascade,
  family_id         uuid not null references families(id) on delete cascade,
  child_id          uuid not null references children(id) on delete cascade,
  kind              activity_kind not null,
  title             text not null,
  instructions      text not null,
  steps             text[] not null default '{}',
  materials         text[] not null default '{}',
  estimated_minutes int check (estimated_minutes > 0),
  resource_id       uuid references resources(id),
  -- kind 'local' only: the generic search phrase, and the place it resolved
  -- to (null when nothing nearby matched).
  local_query       text,
  local_place       jsonb,
  level             int  not null default 1 check (level >= 1),
  status            text not null default 'active' check (status in ('active', 'removed')),
  created_at        timestamptz not null default now()
);
create index on goal_activities(goal_id);

create table goal_cycles (
  id                uuid primary key default gen_random_uuid(),
  goal_id           uuid not null references child_goals(id) on delete cascade,
  family_id         uuid not null references families(id) on delete cascade,
  child_id          uuid not null references children(id) on delete cascade,
  cycle_no          int  not null check (cycle_no >= 1),
  start_date        date not null,
  end_date          date not null,
  focus             text not null,
  checkpoint        text not null,
  status            text not null default 'active' check (status in ('active', 'completed')),
  -- Filled when the cycle ends: done/skipped per activity, removals, parent
  -- notes, checkpoint answer. Shape lives in src/server/db/goals.ts.
  outcome           jsonb,
  model_deployment  text not null,
  prompt_version    text not null,
  created_at        timestamptz not null default now(),
  completed_at      timestamptz,
  unique (goal_id, cycle_no),
  check (end_date > start_date)
);
-- At most one running cycle per goal.
create unique index goal_cycles_one_active on goal_cycles(goal_id) where status = 'active';
create index on goal_cycles(child_id, status);

create table cycle_activities (
  id               uuid primary key default gen_random_uuid(),
  cycle_id         uuid not null references goal_cycles(id) on delete cascade,
  goal_activity_id uuid not null references goal_activities(id) on delete cascade,
  family_id        uuid not null references families(id) on delete cascade,
  times_per_week   int  not null check (times_per_week between 1 and 7),
  unique (cycle_id, goal_activity_id)
);
create index on cycle_activities(cycle_id);

-- Today's day-by-day rows now come from either an old plan's activity or a
-- goal activity in a cycle — exactly one of the two.
alter table plan_activity_days alter column plan_id drop not null;
alter table plan_activity_days alter column activity_id drop not null;
alter table plan_activity_days
  add column goal_activity_id uuid references goal_activities(id) on delete cascade,
  add column cycle_id         uuid references goal_cycles(id) on delete cascade;
alter table plan_activity_days add constraint plan_activity_days_one_source check (
  (activity_id is not null and plan_id is not null and goal_activity_id is null and cycle_id is null)
  or (activity_id is null and plan_id is null and goal_activity_id is not null and cycle_id is not null)
);
create unique index plan_activity_days_goal_activity_day on plan_activity_days(goal_activity_id, day)
  where goal_activity_id is not null;
create index on plan_activity_days(cycle_id) where cycle_id is not null;

-- weekly_minutes defaulted to 60 and nothing in the app ever set it, so a
-- stored 60 can't be told apart from "the parent never said". Null now means
-- "not set" and weekly capacity (src/server/goals/capacity.ts) falls back to
-- an age-based estimate; old-plan code still reads null as 60.
alter table family_constraints alter column weekly_minutes drop not null;
alter table family_constraints alter column weekly_minutes drop default;
update family_constraints set weekly_minutes = null where weekly_minutes = 60;

-- Written only by the service role (goal/cycle jobs, chat tools, activity
-- routes), so parents get read access and nothing else.
alter table goal_sets enable row level security;
alter table child_goals enable row level security;
alter table goal_activities enable row level security;
alter table goal_cycles enable row level security;
alter table cycle_activities enable row level security;

create policy family_read on goal_sets for select using (family_id = current_family_id() or is_ops());
create policy family_read on child_goals for select using (family_id = current_family_id() or is_ops());
create policy family_read on goal_activities for select using (family_id = current_family_id() or is_ops());
create policy family_read on goal_cycles for select using (family_id = current_family_id() or is_ops());
create policy family_read on cycle_activities for select using (family_id = current_family_id() or is_ops());
