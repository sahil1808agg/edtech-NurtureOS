-- Goals first — docs/specs/10-goals-first.md.
--
-- Parents now set goals before uploading a report: they pick from goals the
-- model suggests as typical for the child's age, grade and board, and add
-- their own. goal_suggestions holds what was offered; child_goals.origin
-- records where each goal came from.

create table goal_suggestions (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null references families(id) on delete cascade,
  child_id   uuid not null references children(id) on delete cascade,
  title      text not null,
  -- Same values as findings.area (migration 0021, src/lib/finding-areas.ts).
  area       text not null
    check (area in ('reading_writing','maths','communication','social_emotional','arts','music_movement','additional_languages','other')),
  reason     text not null,
  position   int  not null check (position >= 1),
  -- 'dismissed' = replaced by a later "Suggest different goals" run.
  status     text not null default 'suggested' check (status in ('suggested', 'chosen', 'dismissed')),
  created_at timestamptz not null default now()
);
create index on goal_suggestions(child_id, status);

-- 'typical' = picked from a suggestion, 'parent' = written by the parent,
-- 'report' = built from report findings (everything before this migration).
alter table child_goals
  add column origin text not null default 'report' check (origin in ('typical', 'parent', 'report'));

-- Written only by the service role (suggestions job, goals job).
alter table goal_suggestions enable row level security;
create policy family_read on goal_suggestions for select using (family_id = current_family_id() or is_ops());

-- Set when the suggestions job gives up, so the setup page can say so and
-- offer "Try again" instead of waiting forever; cleared on the next run.
alter table children add column goal_suggestions_error text;
