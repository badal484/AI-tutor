-- Core schema for the AI English speaking tutor (LLD database schema section).
-- Every table carries a UUIDv7 id (made by the API), created_at and updated_at unless noted.
-- turns and usage_ledger are partitioned by month from the first migration (Recommended change 7);
-- a DEFAULT partition catches anything outside the created months, and create_month_partitions()
-- is run nightly by the partition_maintenance job.


create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- Identity and consent ---------------------------------------------------------
create table users (
  id uuid primary key,                       -- the Supabase auth user id (auth.uid())
  email text,
  display_name text,
  role text not null default 'student' check (role in ('student','support','grader','admin')),
  timezone text,                             -- IANA zone from the device, no default (Global-readiness 4)
  country char(2),
  adult_confirmed boolean not null default false,  -- only the fact of being 18 or over is stored
  target_variety text not null default 'international' check (target_variety in ('international','us','uk')),
  voice_accent text,
  quiet_start smallint not null default 21, quiet_end smallint not null default 8,
  reminder_hour smallint,
  deleted_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create unique index users_email on users (lower(email)) where email is not null and deleted_at is null;

create table consents (
  id uuid primary key, user_id uuid not null references users on delete cascade,
  kind text not null check (kind in ('terms','audio_storage','model_improvement','marketing')),
  granted boolean not null, policy_version text not null,
  created_at timestamptz not null default now());
create index on consents (user_id, kind, created_at desc);

create table learner_profiles (
  user_id uuid primary key references users on delete cascade,
  goal text check (goal in ('ielts','interview','everyday')),
  exam_date date, target_band numeric(2,1), cefr text check (cefr in ('A1','A2','B1','B2','C1','C2')),
  first_language text, accent_group text, preferences jsonb not null default '{}',
  daily_minutes smallint not null default 10,
  next_plan jsonb, next_plan_at timestamptz, onboarding_done boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create table learner_params (
  user_id uuid not null references users on delete cascade, key text not null,
  value jsonb not null, changed_at timestamptz not null default now(),
  primary key (user_id, key));

create table placement_results (
  id uuid primary key, user_id uuid not null references users on delete cascade, session_id uuid,
  cefr text, band numeric(2,1), details jsonb not null default '{}',
  created_at timestamptz not null default now());
create index on placement_results (user_id, created_at desc);

create table push_tokens (
  token text primary key, user_id uuid not null references users on delete cascade,
  platform text not null check (platform in ('ios','android','web')),
  created_at timestamptz not null default now());

-- Content ----------------------------------------------------------------------
create table lessons (
  id uuid primary key, code text unique not null,
  mode text not null check (mode in ('ielts_mock','ielts_coach','interview','everyday','placement')),
  title text not null, level text, objectives jsonb not null default '[]', skills text[] not null default '{}',
  version int not null default 1, status text not null default 'active' check (status in ('draft','active','retired')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create table questions (
  id uuid primary key,
  bank text not null check (bank in ('ielts_p1','ielts_p2','ielts_p3','interview','everyday','placement')),
  topic text not null, text text not null, cue_card jsonb, difficulty numeric(3,2) not null default 0.5,
  skills text[] not null default '{}', version int not null default 1,
  status text not null default 'active' check (status in ('draft','active','retired')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on questions (bank, topic) where status = 'active';

create table mistake_taxonomy (
  key text primary key, category text not null, description text not null, example text,
  skill text, active boolean not null default true);

-- Sessions and scoring ---------------------------------------------------------
create table sessions (
  id uuid primary key, user_id uuid not null references users,
  mode text not null check (mode in ('ielts_mock','ielts_coach','interview','everyday','placement')),
  lesson_id uuid references lessons,
  status text not null check (status in ('created','live','ended','failed')),
  end_reason text, region text not null, agent_name text not null, livekit_room text not null,
  device text, release_variant text not null default 'stable', runtime_config jsonb not null,
  engine_version text, plan jsonb,
  agent_epoch int not null default 0, fsm_seq bigint not null default 0, hb_seq bigint not null default 0,
  fsm_state jsonb, billable_s int not null default 0,
  last_heartbeat_at timestamptz, started_at timestamptz, ended_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
-- At most one open session per user (Edge-case review 1): the real guarantee behind the advisory lock.
create unique index one_open_session on sessions (user_id) where status in ('created','live');
create index on sessions (user_id, created_at desc);
create index on sessions (status, last_heartbeat_at) where status in ('created','live');

-- Partitioned by the session's created_at, copied onto each turn, so (session_id, idx) stays unique
-- across partitions and a retried write always lands in the same partition.
create table turns (
  id uuid not null, session_id uuid not null, session_created_at timestamptz not null, user_id uuid not null,
  idx int not null, speaker text not null check (speaker in ('student','tutor')),
  text text not null, audio_key text, audio_file_id text, start_ms int not null, end_ms int not null,
  words jsonb not null default '[]', question_id uuid, question_text text, part smallint,
  scoreable boolean not null default false, interrupted boolean not null default false, latency jsonb,
  created_at timestamptz not null default now(),
  primary key (id, session_created_at),
  unique (session_id, idx, session_created_at)
) partition by range (session_created_at);
create table turns_default partition of turns default;
create index on turns (session_id, idx);

create table assessments (
  id uuid primary key, turn_id uuid not null, session_id uuid not null, user_id uuid not null,
  engine_version text not null,
  status text not null check (status in ('pending','done','failed','superseded')),
  duration_s numeric(8,2), score jsonb, error text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (turn_id, engine_version));
create index on assessments (session_id, status);

-- Step results of score_answer, keyed like the file store the pilot uses (answer id + step key).
create table assessment_steps (
  answer_id text not null, step_key text not null, output jsonb not null,
  created_at timestamptz not null default now(), primary key (answer_id, step_key));

create table session_reports (
  session_id uuid primary key, user_id uuid not null, report_version int not null,
  status text not null check (status in ('partial','ready')), body jsonb not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on session_reports (user_id, created_at desc);

create table calibration_models (
  id text primary key, criterion text not null, stage text not null, params jsonb not null,
  training_set_version text, metrics jsonb, status text not null default 'candidate'
    check (status in ('candidate','live','retired')),
  created_at timestamptz not null default now());

create table disputes (
  id uuid primary key, user_id uuid not null references users on delete cascade,
  kind text not null check (kind in ('score','correction')),
  assessment_id uuid, turn_id uuid, correction_idx int, reason text, note text,
  status text not null default 'open' check (status in ('open','upheld','rejected')),
  resolution text, resolved_by uuid, resolved_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create unique index one_correction_feedback on disputes (user_id, turn_id, correction_idx) where kind = 'correction';

-- Learner memory -----------------------------------------------------------------
create table mistakes (
  id uuid primary key, user_id uuid not null references users on delete cascade, mistake_key text not null,
  status text not null default 'open' check (status in ('open','practising','fixed')),
  occurrences int not null default 1, examples jsonb not null default '[]',
  first_seen_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (user_id, mistake_key));

create table review_cards (
  mistake_id uuid primary key references mistakes on delete cascade, user_id uuid not null,
  card jsonb not null, due timestamptz not null, stability numeric, good_streak int not null default 0,
  last_review timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on review_cards (user_id, due);

create table review_logs (
  id uuid primary key, mistake_id uuid not null references mistakes on delete cascade, user_id uuid not null,
  session_id uuid, rating smallint not null check (rating between 1 and 4), evidence jsonb not null,
  reviewed_at timestamptz not null default now());
create index on review_logs (user_id, reviewed_at);

create table skill_mastery (
  user_id uuid not null references users on delete cascade, skill text not null,
  mastery numeric(4,3) not null check (mastery between 0 and 1), observations int not null default 0,
  updated_at timestamptz not null default now(), primary key (user_id, skill));

create table memory_items (
  id uuid primary key, user_id uuid not null references users on delete cascade,
  kind text not null check (kind in ('interest','goal','context','preference')),
  text text not null, normalized text not null, quote text, source_turn_id uuid,
  confidence numeric(3,2) not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (user_id, normalized));

create table memory_suppressions (
  user_id uuid not null references users on delete cascade, normalized text not null,
  created_at timestamptz not null default now(), primary key (user_id, normalized));

create table memory_applied (
  session_id uuid primary key, user_id uuid not null, delta jsonb not null,
  applied_at timestamptz not null default now());

create table cohort_priors (
  cohort_key text not null, skill text not null, mastery numeric(4,3) not null, learners int not null check (learners >= 50),
  computed_at timestamptz not null, primary key (cohort_key, skill));

-- Billing and usage ----------------------------------------------------------------
create table plans (
  id uuid primary key, code text unique not null, name text not null, region text not null,
  price_minor int not null, currency char(3) not null, interval text not null check (interval in ('month','year','none')),
  voice_minutes int not null, mock_tests int not null default 0, features jsonb not null default '{}',
  provider_plan_ids jsonb not null default '{}', active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create table subscriptions (
  id uuid primary key, user_id uuid not null references users, plan_id uuid not null references plans,
  provider text not null check (provider in ('stripe','apple','google_play','manual')), provider_sub_id text not null,
  provider_customer_id text,
  status text not null check (status in ('trialing','active','past_due','grace','cancelled','expired')),
  period_start timestamptz, period_end timestamptz, cancel_at timestamptz, trial_end timestamptz,
  last_event_at timestamptz not null,                    -- ignore older out-of-order events
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (provider, provider_sub_id));
create index on subscriptions (user_id) where status in ('trialing','active','past_due','grace');

create table payments (
  id uuid primary key, subscription_id uuid references subscriptions, user_id uuid,
  user_hash text,                                        -- set when the user link is pseudonymised
  provider text not null, provider_payment_id text not null, amount_minor int not null,
  currency char(3) not null, tax_minor int, fee_minor int, status text not null, raw jsonb not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (provider, provider_payment_id));
create index on payments (user_id, created_at desc);

create table refunds (
  id uuid primary key, payment_id uuid not null references payments, user_id uuid,
  provider_refund_id text, amount_minor int not null, currency char(3) not null, reason text not null,
  status text not null check (status in ('requested','pending','succeeded','failed','rejected')),
  requested_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create table webhook_events (
  id uuid primary key, provider text not null, provider_event_id text not null,
  event_type text not null, signature_ok boolean not null, raw_body bytea not null,
  received_at timestamptz not null default now(), processed_at timestamptz, error text,
  unique (provider, provider_event_id));

create table usage_ledger (
  id uuid not null, user_id uuid not null, session_id uuid,
  kind text not null check (kind in ('voice_s','llm_in_tok','llm_out_tok','tts_chars','stt_s','assess_s','grant_s','topup_s')),
  quantity bigint not null, unit_cost_usd numeric(12,9), provider text, model text, reason text,
  idem_key text not null, at timestamptz not null default now(),
  primary key (id, at), unique (idem_key, at)
) partition by range (at);
create table usage_ledger_default partition of usage_ledger default;
create index on usage_ledger (user_id, at);

create table cost_daily (
  day date not null, provider text not null, kind text not null, plan_code text not null default 'all',
  quantity bigint not null, cost_usd numeric(14,6) not null, primary key (day, provider, kind, plan_code));

-- One row per user, whatever provider charged them.
create view entitlements as
select u.id as user_id,
       coalesce(p.code, 'free') as plan_code,
       coalesce(p.voice_minutes, (select voice_minutes from plans where code = 'free'), 0) as voice_minutes,
       coalesce(p.mock_tests, (select mock_tests from plans where code = 'free'), 0) as mock_tests,
       s.provider, s.period_start, s.period_end, s.status
from users u
left join lateral (
  select * from subscriptions s where s.user_id = u.id
    and s.status in ('trialing','active','past_due','grace') order by s.period_end desc nulls last limit 1) s on true
left join plans p on p.id = s.plan_id;

-- Control and evaluation ---------------------------------------------------------------
create table prompt_versions (
  id uuid primary key, name text not null, version int not null, body text not null,
  model text not null, params jsonb not null default '{}', langfuse_ref text, created_by uuid,
  created_at timestamptz not null default now(), unique (name, version));

create table app_config (key text primary key, value jsonb not null, version int not null default 1, updated_by uuid,
  updated_at timestamptz not null default now());
create table feature_flags (key text primary key, rule jsonb not null, version int not null default 1,
  updated_at timestamptz not null default now());

create table releases (
  id uuid primary key, kind text not null check (kind in ('prompt','config','calibration','policy')),
  target text not null, from_version text not null, to_version text not null, rationale text, gate_results jsonb,
  status text not null check (status in ('proposed','gating','rejected','gate_error','approved','shadow',
                                         'canary','promoted','rolled_back','cancelled')),
  canary_pct smallint not null default 10 check (canary_pct between 0 and 100), salt text not null,
  approved_by uuid, approved_at timestamptz, started_at timestamptz, ended_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create unique index one_active_release on releases (target) where status in ('shadow','canary');

create table release_metrics (release_id uuid, arm text, hour timestamptz, metrics jsonb not null,
  primary key (release_id, arm, hour));

create table eval_items (id uuid primary key, kind text not null, source text not null default 'sample',
  user_id uuid, turn_id uuid, payload jsonb not null, accent_group text,
  created_at timestamptz not null default now());
create table eval_sets (id uuid primary key, name text not null, version int not null, locked boolean not null,
  item_ids uuid[] not null, created_at timestamptz not null default now(), unique (name, version));
create table eval_runs (id uuid primary key, set_id uuid references eval_sets, target_version text not null,
  metrics jsonb, status text not null, created_at timestamptz not null default now());
create table eval_findings (id uuid primary key, session_id uuid, user_id uuid, check_name text not null,
  passed boolean not null, detail jsonb, created_at timestamptz not null default now());
create table human_labels (id uuid primary key, item_id uuid not null references eval_items on delete cascade,
  grader_id uuid not null, bands jsonb not null, note text, created_at timestamptz not null default now(),
  unique (item_id, grader_id));

-- Platform -----------------------------------------------------------------------------
create table outbox (
  id uuid primary key, event text not null, aggregate_id text, payload jsonb not null,
  available_at timestamptz not null default now(), attempts int not null default 0,
  dispatched_at timestamptz, result_at timestamptz, last_error text,
  created_at timestamptz not null default now());
create index outbox_pending on outbox (available_at) where dispatched_at is null;

create table job_runs (
  id uuid primary key, workflow text not null, idem_key text not null,
  status text not null check (status in ('running','succeeded','failed')),
  result jsonb, error text, attempts int not null default 1,
  started_at timestamptz not null default now(), finished_at timestamptz,
  unique (workflow, idem_key));

create table idempotency_keys (
  user_id text not null, key text not null, request_hash text not null, status_code int,
  response jsonb, created_at timestamptz not null default now(), primary key (user_id, key));

create table notification_log (
  id uuid primary key, kind text not null, target_id text not null, user_id uuid, channel text not null,
  status text not null default 'sent', created_at timestamptz not null default now(),
  unique (kind, target_id));

create table audit_log (
  id uuid primary key, actor uuid, actor_role text, action text not null, target text not null,
  before jsonb, after jsonb, reason text, created_at timestamptz not null default now());
create index on audit_log (target, created_at desc);

create table data_exports (
  id uuid primary key, user_id uuid not null references users on delete cascade,
  status text not null check (status in ('requested','ready','failed')), object_key text, file_id text,
  expires_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());

-- updated_at triggers
do $$ declare t text; begin
  foreach t in array array['users','learner_profiles','lessons','questions','sessions','assessments',
    'session_reports','disputes','mistakes','review_cards','memory_items','plans','subscriptions','payments',
    'refunds','releases','data_exports']
  loop execute format('create trigger %I_updated before update on %I for each row execute function set_updated_at()', t, t);
  end loop; end $$;

-- Monthly partitions: create the given month and the next `ahead` months for both partitioned tables.
create or replace function create_month_partitions(from_month date, ahead int) returns void language plpgsql as $$
declare m date; nm date; tbl text;
begin
  for i in 0..ahead loop
    m := date_trunc('month', from_month)::date + make_interval(months => i);
    nm := m + interval '1 month';
    foreach tbl in array array['turns','usage_ledger'] loop
      if to_regclass(format('%s_%s', tbl, to_char(m, 'YYYYMM'))) is null then
        execute format('create table %I partition of %I for values from (%L) to (%L)',
          format('%s_%s', tbl, to_char(m, 'YYYYMM')), tbl, m, nm);
      end if;
    end loop;
  end loop;
end $$;

-- Row-level security: students read only their own rows through Supabase; the API's service role
-- bypasses RLS and every repository filters by user_id explicitly. auth.uid() exists only on Supabase,
-- so the policies are created only where the auth schema is present (not in local tests).
do $$ declare t text; begin
  if exists (select 1 from pg_namespace where nspname = 'auth') then
    foreach t in array array['consents','learner_profiles','learner_params','placement_results','sessions',
      'session_reports','disputes','mistakes','review_cards','review_logs','skill_mastery','memory_items',
      'subscriptions','data_exports']
    loop
      execute format('alter table %I enable row level security', t);
      execute format('create policy own_rows on %I for select using (user_id = auth.uid())', t);
    end loop;
    alter table users enable row level security;
    create policy own_row on users for select using (id = auth.uid());
  end if; end $$;

-- Partitions for this month and the next three; the nightly job keeps three months ahead.
select create_month_partitions(date_trunc('month', now())::date, 3);
