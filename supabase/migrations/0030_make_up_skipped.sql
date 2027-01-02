-- Making up a skipped session (Not today on a goal activity).
--
-- When a parent taps Not today, the session moves to the next day that cycle
-- week with room for it (goals/schedule.ts pickMakeUpDay). The new row keeps
-- the day it makes up in `made_up_for`, so undoing the Not today removes it
-- again, and Today can say where the skipped session went.

alter table plan_activity_days add column made_up_for date;
