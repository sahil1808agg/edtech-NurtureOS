-- Goals are now only set for as many as fit the child's week, all active
-- (decided 2026-12-13): a list of long-term goals that also had "coming up
-- later" ones read as two kinds of goal. Goals already saved as "upcoming"
-- are retired; the area comes back as a goal when one is achieved or the
-- parent asks. The status value stays allowed so history isn't rewritten
-- beyond this one move.

update child_goals set status = 'retired', updated_at = now() where status = 'upcoming';
