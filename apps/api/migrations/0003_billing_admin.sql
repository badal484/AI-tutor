-- Billing and the admin console (LLD admin console and payment webhooks).

-- Our grace period after a provider stops retrying a failed renewal (3 days, then Free with data kept),
-- the card's or store account's country for the price-region check, and the store environment.
alter table subscriptions add column grace_until timestamptz;
alter table subscriptions add column country text;
alter table subscriptions add column environment text;
create index subscriptions_grace on subscriptions (grace_until) where status = 'grace';
create index subscriptions_reconcile on subscriptions (provider, updated_at);
create index on refunds (payment_id);
create index on refunds (provider_refund_id) where provider_refund_id is not null;

-- Admin lookups: users by name, the open disputes queue, the blind grading queue.
create index users_display_name on users (lower(display_name));
create index on disputes (status, created_at) where status = 'open';
create index on human_labels (grader_id);
create index on eval_items (created_at);
create index on usage_ledger (at, provider);
