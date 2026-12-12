-- Learner memory (LLD learner memory and spaced repetition): the live tutor's events, kept so the
-- session's wrap-up can rate FSRS cards from drills and retries, and the indexes the planner reads by.

-- Append-only: every agent event except the coalesced state snapshots. (session_id, epoch, fsm_seq) is
-- unique, so a retried event from the same agent run is stored once.
create table session_events (
  id uuid primary key, session_id uuid not null references sessions on delete cascade, user_id uuid not null,
  epoch int not null, fsm_seq bigint not null, kind text not null, data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (session_id, epoch, fsm_seq));
create index on session_events (session_id, fsm_seq);

create index on mistakes (user_id, status, last_seen_at desc);
create index on memory_items (user_id, confidence desc);
create index on skill_mastery (skill);

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'auth') then
    alter table session_events enable row level security;
    create policy own_rows on session_events for select using (user_id = auth.uid());
  end if; end $$;
