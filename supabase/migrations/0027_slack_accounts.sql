-- Accounts created from Slack (docs/specs/12-slack-first.md §1).
--
-- A parent's first message to the NurtureOS bot creates their account from
-- their Slack identity. `source` records where an account started, for
-- reporting only. auth_user_id_by_email lets the server find a parent who
-- already signed up on the web with the same email, so Slack links to that
-- account instead of making a second one.

alter table profiles
  add column source text not null default 'web' check (source in ('web', 'slack'));

create or replace function auth_user_id_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1;
$$;

revoke all on function auth_user_id_by_email(text) from public, anon, authenticated;
grant execute on function auth_user_id_by_email(text) to service_role;
