-- One row per usage write's natural key. usage_ledger's own unique key has to include `at` (the table is
-- partitioned by it), so two copies of the same write made a moment apart both got in. Claiming the key
-- here first, in the same statement as the ledger insert, makes the dedupe atomic.
create table usage_idem (
  idem_key text primary key,
  at timestamptz not null default now()
);
create index on usage_idem (at);

insert into usage_idem (idem_key, at)
select idem_key, max(at) from usage_ledger where at > now() - interval '35 days' group by idem_key
on conflict do nothing;
