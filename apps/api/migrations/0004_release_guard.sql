-- Canary guard (LLD config, canary and rollback): the learner signals the hourly guard compares
-- between a release's canary and stable arms.

-- Times the tutor cut the learner off in a lesson (the agent's turn_cutoff signal).
alter table sessions add column cutoffs int not null default 0;
create index sessions_variant on sessions (release_variant, created_at);

-- A learner's thumbs up or down on a whole lesson, from the report screen. One per lesson; the latest wins.
create table session_ratings (
  session_id uuid primary key, user_id uuid not null references users on delete cascade,
  helpful boolean not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on session_ratings (user_id);
