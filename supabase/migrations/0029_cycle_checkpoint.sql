-- The cycle-end job (docs/specs/09-goals-and-cycles.md, flow 4, revised 2027-01-01).
--
-- On a cycle's last day the parent is asked its checkpoint question with
-- Yes / Partly / Not yet buttons. The answer is kept on the cycle until the
-- cycle closes the next morning, when it goes into `outcome` and shapes the
-- next cycle. `checkpoint_asked_at` makes sure the question is posted once.

alter table goal_cycles
  add column checkpoint_answer   text check (checkpoint_answer in ('yes', 'partly', 'not_yet')),
  add column checkpoint_asked_at timestamptz;

-- The job's daily work lists: cycles ending today (to ask) and ended (to close).
create index on goal_cycles(status, end_date);
