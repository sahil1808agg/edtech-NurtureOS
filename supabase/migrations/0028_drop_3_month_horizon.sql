-- Long-term goals run for 6 months or more (docs/prompt-review.md, goals review).
--
-- '3_months' is no longer a goal horizon. Existing 3-month goals become
-- 6-month ones, and pending goal proposals are rewritten the same way so
-- applying one doesn't fail the new check. Applied and discarded proposals
-- are history and left as they were.

update child_goals set horizon = '6_months' where horizon = '3_months';

update goal_proposals
set output = replace(output::text, '"horizon": "3_months"', '"horizon": "6_months"')::jsonb
where status = 'pending' and output::text like '%"horizon": "3_months"%';

alter table child_goals drop constraint if exists child_goals_horizon_check;
alter table child_goals
  add constraint child_goals_horizon_check check (horizon in ('6_months', '1_year', 'multi_year'));
