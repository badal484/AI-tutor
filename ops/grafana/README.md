# Grafana dashboards

Four dashboards, each in `dashboards/` as JSON that Grafana can import or provision:

| Dashboard        | What it answers                                                                                                                                            | Data       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Live quality     | First-audio p50 and p95 by hop, variant and region; cut-offs; interruptions; fallbacks; rooms live                                                         | Prometheus |
| Scoring health   | Oldest scoring run, unscored answers, outbox, failed workflows, scoring time and cost per answer                                                           | both       |
| Eval and release | Each canary against stable, guard by guard with the breach line; gate runs; nightly findings; agreement with human graders by criterion and first language | Postgres   |
| Business         | Active learners, minutes, provider cost per minute, gross margin per plan, trial conversion, failed payments                                               | Postgres   |

`apps/api/test/dashboards.test.ts` checks them in CI: every Prometheus query must name a metric the API
or worker exports, and every SQL query must run against the migrations.

## Setting up

The dashboards expect two data sources with fixed uids, `prometheus` and `postgres`.

**Grafana Cloud.** The Grafana UI picks its own uid for a new data source, so create the two with
the HTTP API instead (a service account token with the Admin role, from Administration > Service
accounts). Replace the values in angle brackets:

```sh
G=https://<your-stack>.grafana.net
curl -sS -X POST "$G/api/datasources" -H "Authorization: Bearer <token>" -H "content-type: application/json" \
  -d '{"name":"Prometheus","uid":"prometheus","type":"prometheus","access":"proxy","url":"<prometheus query URL>",
       "basicAuth":true,"basicAuthUser":"<prometheus user id>","secureJsonData":{"basicAuthPassword":"<token with metrics:read>"}}'
curl -sS -X POST "$G/api/datasources" -H "Authorization: Bearer <token>" -H "content-type: application/json" \
  -d '{"name":"Postgres","uid":"postgres","type":"grafana-postgresql-datasource","url":"<host>:<port>","user":"grafana_ro",
       "secureJsonData":{"password":"<password>"},"jsonData":{"database":"postgres","sslmode":"require"}}'
```

Then Dashboards > New > Import, and upload each JSON file.

**Self-hosted.** Mount `provisioning/datasources` at `/etc/grafana/provisioning/datasources`,
`provisioning/dashboards` at `/etc/grafana/provisioning/dashboards` and `dashboards/` at
`/etc/grafana/dashboards/ai-tutor`, and give the Grafana container `PROMETHEUS_URL`, `PROMETHEUS_USER`,
`PROMETHEUS_TOKEN`, `GRAFANA_DB_HOST` (host:port), `GRAFANA_DB_NAME`, `GRAFANA_DB_USER` and
`GRAFANA_DB_PASSWORD`.

## A read-only database role

Grafana only needs these columns. Column grants and the `grafana_assessments` view keep transcripts,
the quotes inside scores, lesson plans, graders' notes, raw payment payloads and emails out of reach
(run once as the database owner, with your own password):

```sql
create role grafana_ro login password '<choose one>';
grant usage on schema public to grafana_ro;
-- Scores without their text: only each criterion's band, never the quotes and corrections.
create view grafana_assessments as
  select id, turn_id, session_id, user_id, engine_version, status, duration_s, created_at,
    case when jsonb_typeof(score->'criteria') = 'object' then
      (select jsonb_object_agg(k, jsonb_build_object('band', v->'band')) from jsonb_each(score->'criteria') as e(k, v))
    end as criteria
  from assessments;
grant select on grafana_assessments, usage_ledger, cost_daily, releases, release_metrics,
  eval_runs, eval_findings, subscriptions, plans to grafana_ro;
grant select (id, user_id, mode, lesson_id, status, end_reason, region, agent_name, device, release_variant,
  engine_version, billable_s, cutoffs, started_at, ended_at, created_at, updated_at) on sessions to grafana_ro;
grant select (id, item_id, grader_id, bands, created_at) on human_labels to grafana_ro;
grant select (session_id, speaker, interrupted) on turns to grafana_ro;
grant select (id, turn_id, user_id) on eval_items to grafana_ro;
grant select (user_id, first_language) on learner_profiles to grafana_ro;
grant select (id, subscription_id, provider, amount_minor, currency, tax_minor, fee_minor, status, created_at)
  on payments to grafana_ro;
-- Refunds by amount only, so a partly refunded payment counts what was kept.
grant select (payment_id, amount_minor, status) on refunds to grafana_ro;
```

On Supabase, use the session pooler's host and port and keep `sslmode: require`.

### Updating a role made with older instructions

Grants only add, so a `grafana_ro` made from an earlier version of this page can still read whole
tables (scores, lesson plans, graders' notes). Take everything away first:

```sql
revoke all on all tables in schema public from grafana_ro;
drop view if exists grafana_assessments;
```

Then run the block above again without its first line (`create role`).

## Notes

- The Business dashboard turns rupee revenue into dollars with its "Rupees per dollar" box (85 by
  default); change it to the rate you use for reporting.
- "Safety flags a person confirmed" stands in for the evaluator's agreement with people until reviewers
  also label lessons that passed; it is the confirmed share of reviewed safety failures.
- Provider latency for Azure and Gemini lives in the `llm.call` and `score.*` trace spans (Tempo or
  Langfuse), not in Prometheus.
