-- The weekly propose_changes job drafts releases from last week's findings and correction feedback.
-- A draft waits for a person to write the new version and send it to the eval gate, or to dismiss it.
alter table releases drop constraint releases_status_check;
alter table releases add constraint releases_status_check check (status in ('draft','proposed','gating','rejected',
  'gate_error','approved','shadow','canary','promoted','rolled_back','cancelled'));
alter table releases add column proposal jsonb;
create index releases_drafts on releases (created_at) where status = 'draft';
