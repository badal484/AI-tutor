-- The offline gate runs outside the proposer's hands: a gate runner claims a gating release, runs the
-- suites and posts the result. A claim older than an hour can be taken again.
alter table releases add column gate_claimed_at timestamptz;
create index releases_gating on releases (created_at) where status = 'gating';
