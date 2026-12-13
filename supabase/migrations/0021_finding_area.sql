-- Findings were one flat list — reading, maths, feelings and music mixed
-- together — so a parent had to read every one to get the picture. The
-- analyse model now tags each finding with the area it's about, and the app
-- groups by it. The allowed values mirror FINDING_AREAS in
-- src/lib/finding-areas.ts. Nullable: findings saved before this have none.

alter table findings add column area text
  check (area in ('reading_writing','maths','communication','social_emotional','arts','music_movement','additional_languages','other'));
