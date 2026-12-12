# Fluvera: AI English speaking tutor

An AI tutor that scores IELTS-style spoken English answers and helps learners improve.

Built so far:

- **Band scoring test:** the offline pipeline that turns one recorded answer into four IELTS Speaking
  criterion bands, the harness that checks those bands against blind grades from trained examiners,
  and the pages used to collect and grade the 50-answer pilot set. Until the harness says the scorer
  agrees with humans often enough, no overall band is shown to anyone.
- **Backend core:** sign-in with Supabase, the Postgres schema and migrations, the learner API
  (profile, consents, sessions, reports, progress, disputes, data export and account deletion), the
  internal API the voice agent calls, and background jobs (scoring, session wrap-up, privacy, sweeps)
  driven from an outbox, run inline or on Hatchet.
- **Live voice tutor:** the LiveKit agent that runs each lesson: Deepgram Flux speech to text,
  Gemini Flash-Lite replies, Deepgram Aura-2 voices, each with a fallback; the scripted IELTS
  examiner with part 2 timers, coaching, interview and conversation modes, the correction policy,
  turn recording, billing heartbeats, reconnects and resuming after a restart.

## What's in the repo

```
apps/
  api/      Node 22 + Express 5 + TypeScript: scoring pipeline, pilot API, command-line tools
    src/modules/assessment/   transcribe → pronounce → features → rubric → calibrate, session bands
    src/modules/evals/        agreement metrics, the scoring gate, calibration fitting, reports
    src/modules/pilot/        pilot answers, blind grades, consent, file-based store
    src/modules/storage/      audio storage behind one interface: local disk or ImageKit
    src/modules/payments/     the seam for Stripe (interface only; not part of this module)
    src/modules/sessions/     live session lifecycle: LiveKit rooms, the session lock, agent epochs
    src/modules/reports/      session reports, progress, disputes, correction feedback
    src/modules/users/        profile, consents, usage and minutes, export, deletion
    src/modules/content/      the original question bank, lessons, skills and the mistake list
    src/modules/memory/       learner memory: mistakes and FSRS reviews, skill mastery, level,
                              remembered facts, and the lesson planner that uses them
    src/modules/config/       runtime config registry: canary releases and kill switches
    src/workflows/            background jobs and the events that trigger them
    src/platform/             outbox, dispatcher, job runner (inline or Hatchet), cron, metrics
                              and error reports
    src/http/                 learner routes (/v1), agent routes (/internal), auth, idempotency
    migrations/               Postgres schema, applied in order on start or by `npm run migrate`
    prompts/                  rubric prompt and band descriptors (versioned by content hash)
    test/                     vitest suite; every provider is mocked, no keys needed
  agent/    Node 22 + TypeScript LiveKit agent: one job per lesson room
    src/core/                 session controller, lesson state machines, correction policy, prompt,
                              turn recorder, billing clock (no LiveKit imports: unit-tested alone)
    src/api/                  the API client, service tokens and the ordered write queue
    src/livekit/              LiveKit wiring: models with fallbacks, the voice.Agent, room events
    test/                     vitest suite on a manual clock; no keys or network needed
  web/      React (Vite) learner app, plus the pilot's record and grading pages under /pilot
    src/learner/              sign-in, age check and consents, onboarding, home, practice, the
                              live lesson (LiveKit), reports, history, progress, memory, account
  mobile/   React Native CLI learner app for Android and iOS (not Expo); same screens as the web
            app, LiveKit on native WebRTC. Keeps its own node_modules and lockfile
ops/
  prometheus/alerts.yml       alert rules for the metrics below
packages/
  core/     shared by web and mobile: the learner API client, response types, interface strings,
            lesson helpers (captions, timers, gates) and the test doubles both apps' tests use
```

## Quick start (no keys needed)

Needs Node 22 and ffmpeg (`brew install ffmpeg`, `sudo apt install ffmpeg`, or `winget install ffmpeg`).

```bash
npm install
npm test            # the API, agent and web test suites
npm run lint && npm run typecheck && npm run build
```

See the learner app with sample data, no keys or sign-in needed:

```bash
npm run demo          # the web app on http://localhost:5173/demo.html
npm run demo:phone    # every phone screen in a browser (run npm install in apps/mobile first)
```

Without keys, the real app (`npm run dev:web`) shows only the sign-in page, because everything after
it needs Supabase and the API. The demo runs the same screens on a fake API with a sample learner.

Run the pilot tools locally:

```bash
cp apps/api/.env.example apps/api/.env      # then set ADMIN_TOKEN, RECORDER_TOKEN and GRADER_TOKENS
npm run dev                                 # API on http://localhost:8080
npm run dev:web                             # pages on http://localhost:5173/pilot
```

Make each access code long and random, for example with `openssl rand -hex 24`. Recording and
grading work without any provider key; scoring needs the keys below.

### Database and background jobs

`DATABASE_URL` picks the database. With no setting the API uses an embedded Postgres (PGlite) under
`apps/api/data/db`, so everything runs locally without an account; tests use `pglite://memory`. In
production it is the Supabase connection string (the pooler on port 6543). With `RUN_MIGRATIONS=true`
the API applies `apps/api/migrations` on start; otherwise run `npm run migrate -w @ai-tutor/api`.

`JOB_RUNNER=inline` (the default) runs background jobs inside the API process, which is fine for
local work and tests. In production set `JOB_RUNNER=hatchet` with `HATCHET_CLIENT_TOKEN`, and run the
worker as its own process: `npm run worker -w @ai-tutor/api` (or `node dist/worker.js` in the image).
Every job is triggered by a row in the `outbox` table, so an event is never lost if a job engine is
down, and every job records its run in `job_runs`, so a retried event does no work twice.

### The voice agent

```bash
cp apps/agent/.env.example apps/agent/.env   # API address, the shared secret, LiveKit and provider keys
npm run dev -w @ai-tutor/agent               # joins LiveKit as AGENT_NAME and waits for lessons
```

The API creates each lesson's room with a token that dispatches the agent by name and carries the
session id. The agent bootstraps from the API (plan, learner card, runtime config, saved state),
then runs the lesson:

- **Turn taking:** Flux decides when a turn ends and can end it early (eager end of turn), so the
  reply starts drafting while the learner finishes. A2/B1 learners get 0.3 s more pause before the
  turn ends. If Flux fails, Nova-3 takes over with LiveKit's turn detector model.
- **What the tutor says:** code decides, the LLM only words it. The IELTS mock is the examiner's
  fixed script with the part 2 timers (one minute to prepare, two minutes to talk, ending early after
  10 s of silence once a minute has passed). Other modes give the LLM one instruction per turn and
  a correction allowance; the tutor reports language points with `flag_error`, and a standard form
  of any major variety of English is never corrected.
- **Saving:** each answer is cut from the learner's microphone with 300 ms either side, encoded as
  Opus, uploaded and saved in order. If the API is down, up to 50 turns wait and are retried.
- **Time and money:** a heartbeat every 15 s reports billable time (time disconnected doesn't count).
  When minutes run out the tutor says a closing line and ends; it also stops at the session's
  maximum length on its own if the API can't be reached.
- **Drops and restarts:** if the learner drops, the lesson clock stops and the tutor waits 60 s.
  A restarted agent resumes from the saved state with "Sorry, I lost you for a moment". A newer
  agent fences the old one out (epoch), which then stops without writing.

## Keys and accounts

All keys come from environment variables (`apps/api/.env` locally, the host's secret settings in
production). `.env` is gitignored; `apps/api/.env.example` lists every setting.

| Setting                                                                                                         | What it's for                                                | Needed for                  |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------- |
| `DEEPGRAM_API_KEY`                                                                                              | Deepgram speech to text, Nova-3 pre-recorded                 | scoring                     |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`                                                                       | Azure AI Speech, Pronunciation Assessment                    | scoring                     |
| `GEMINI_API_KEY`                                                                                                | Gemini rubric scoring and the answer-relevance check         | scoring                     |
| `MEMORY_LLM_MODEL`, `PLAN_LLM_MODEL`                                                                            | Gemini models for remembered facts and plan wording          | optional (have defaults)    |
| `OPENAI_API_KEY`                                                                                                | OpenAI as the rubric fallback                                | optional                    |
| `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT`                                                                 | private audio storage on ImageKit                            | `STORAGE_PROVIDER=imagekit` |
| `ADMIN_TOKEN`                                                                                                   | the founder: list, score and delete answers                  | pilot                       |
| `RECORDER_TOKEN`                                                                                                | the recording page                                           | pilot                       |
| `GRADER_TOKENS`                                                                                                 | one code per trainer, `trainer_a:code,trainer_b:code`        | pilot                       |
| `DATABASE_URL`                                                                                                  | Supabase Postgres connection string                          | production                  |
| `SUPABASE_URL`                                                                                                  | Supabase project URL; sign-in tokens are checked here        | learner API                 |
| `SUPABASE_JWT_SECRET`                                                                                           | only for projects still on the shared JWT secret             | optional                    |
| `INTERNAL_SERVICE_SECRET`                                                                                       | shared by the API and the voice agent, 32+ characters        | live sessions               |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`                                                          | LiveKit Cloud rooms, tokens and webhooks                     | live sessions               |
| `HATCHET_CLIENT_TOKEN`                                                                                          | Hatchet Cloud for background jobs                            | `JOB_RUNNER=hatchet`        |
| `RESEND_API_KEY`, `EMAIL_FROM`                                                                                  | emails (export ready, report ready)                          | optional                    |
| `FCM_SERVICE_ACCOUNT_JSON`                                                                                      | phone notifications (practice and trial reminders)           | optional                    |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICES`                                                   | Stripe Checkout, the customer portal, webhooks and refunds   | web payments                |
| `APPLE_BUNDLE_ID`, `APPLE_ISSUER_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_ROOT_CERTS`, `APPLE_PRODUCTS` | App Store purchases and Server Notifications V2              | iPhone payments             |
| `GOOGLE_PLAY_PACKAGE`, `GOOGLE_PLAY_SERVICE_ACCOUNT`, `GOOGLE_PLAY_PRODUCTS`                                    | Google Play purchases, refunds and status checks             | Android payments            |
| `GOOGLE_PUBSUB_AUDIENCE`, `GOOGLE_PUBSUB_SERVICE_ACCOUNT`                                                       | checking Play's real-time notifications                      | Android payments            |
| `API_BASE_URL` (agent)                                                                                          | where the agent reaches the API's `/internal` routes         | live sessions               |
| `DEEPGRAM_API_KEY` (agent)                                                                                      | Flux and Nova-3 live speech to text, Aura-2 voices           | live sessions               |
| `GOOGLE_API_KEY` (agent)                                                                                        | Gemini replies and the Gemini fallback voice                 | live sessions               |
| `OPENAI_API_KEY` (agent)                                                                                        | the fallback LLM when Gemini is slow or down                 | optional                    |
| `METRICS_TOKEN`, `METRICS_PORT`                                                                                 | the scrape token for `/metrics`; the worker's metrics port   | monitoring                  |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` (API, worker and agent)                                    | error reports to Sentry, with personal data stripped         | optional                    |
| `OPS_ALERT_EMAIL` (worker)                                                                                      | canary rollback and promotion notices                        | optional                    |
| `EVAL_LLM_MODEL` (worker)                                                                                       | the nightly evaluator's Gemini model (uses `GEMINI_API_KEY`) | optional                    |
| `OTLP_TRACES_URL`, `OTLP_TRACES_HEADERS` (API, worker and agent)                                                | traces to Grafana Tempo (or any OTLP/HTTP backend)           | optional                    |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` (API, worker and agent)                       | LLM call spans to Langfuse; deleted with the learner         | optional                    |
| `POSTHOG_API_KEY`, `POSTHOG_HOST` (API and worker)                                                              | product events to PostHog (US host by default)               | optional                    |
| `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID`, `POSTHOG_API_HOST` (worker)                                   | deleting a learner's PostHog person when the account goes    | with PostHog                |
| `AGENT_NAME`, `DEEPGRAM_HOST` (agent)                                                                           | the region's agent pool; a regional Deepgram host            | optional                    |

A missing key fails at the step that needs it, with the setting's name in the message; nothing
falls back silently.

## The learner web app

```bash
cp apps/web/.env.example apps/web/.env.local   # set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev                                    # API on http://localhost:8080
npm run dev:web                                # app on http://localhost:5173
```

Learners sign in with Google only: there is no password or emailed code. In Supabase, turn on
Authentication > Providers > Google (with a Google Cloud OAuth client), turn off Email, and add the
web app's address and the phone app's `aitutor://auth-callback` redirect to the allowed redirect URLs. The first visit asks for their birth
year (only "18 or over" is kept), shows the AI notice and takes the terms and recording choices,
then asks about their goals. A live lesson needs the API's LiveKit keys and a running agent. The
interface strings live in `packages/core/src/strings.en.ts`, shared with the phone app, so other
languages can be added later.

The app uses browser routes (`/practice`, `/sessions/:id`), so the host must serve `index.html`
for any path it doesn't have a file for (on Netlify, Vercel or Cloudflare Pages that's a single
rewrite rule). Set the API's `CORS_ORIGIN` to the app's address.

### A preview with sample data

`npm run demo` serves it locally; `npm run build:demo -w @ai-tutor/web` builds `apps/web/dist-demo/`: the same screens running on
an in-page fake API with a sample learner, and a scripted lesson in place of the voice call. It
needs no keys or API, so it can be put on any static host to show the app. It never talks to
Supabase, LiveKit or the API.

## The learner phone app

The Android and iOS app lives in `apps/mobile` and is built with the React Native CLI. It has the
same screens as the web app and talks to the same API. See [apps/mobile/README.md](apps/mobile/README.md)
for running it on an emulator or a phone. Its settings are `API_URL`, `SUPABASE_URL` and
`SUPABASE_ANON_KEY`, read from the shell when Metro bundles the app.

## Running the pilot

1. **Record.** Volunteers record on the _Record an answer_ page (Part 2: one minute to prepare,
   two to speak), or recordings made elsewhere are added on _Upload a recording_ or in bulk with
   `npm run import-answers -- --manifest answers.csv`. Each answer carries a speaker code (never a
   name), first language, accent group and the two consent ticks.
2. **Grade blind.** Two trainers grade every answer on _Grade (trainers)_. The queue shows only the
   question and the audio: no AI score, no other trainer's grades, no accent or first language.
   Spreadsheet grades can be imported with `npm run import-grades -- --file grades.csv`.
3. **Score.** `npm run score -- --all`. Each step's result is stored, so a rerun only pays for
   what changed.
4. **Calibrate.** `npm run calibrate -- --promote` fits one isotonic curve per criterion on the
   train split and sizes the confidence intervals; then `npm run score -- --all` again (no provider
   calls, only the bands change). Once learners are using the app, leave out `--promote` and ship the
   printed version as a calibration release instead (see the release loop below).
5. **Evaluate.** `npm run eval -- --split locked --publish` writes a JSON and a Markdown report under
   `apps/api/data/reports/` and the published agreement the public gate reads.

The locked test set is a fixed 20% of speakers, chosen by a hash of the speaker code. Calibration
never sees it, so the locked report is the honest number.

**The gate** (from the blueprint and LLD): per criterion, AI within half a band of the human average
on at least 75% of answers, no worse than the two trainers are with each other, and for every accent
group with 30 or more answers, error within 0.25 of the overall error. A candidate engine also may
not drop within-half agreement by more than 0.10 against a stable baseline report
(`--baseline reports/<file>.json`). In a learner session, an overall band appears only when every
criterion is calibrated, its published agreement clears the bar, and there are at least 90 seconds of
scored speech; otherwise only the range is shown.

**Withdrawing consent:** `DELETE /v1/pilot/items/:id` with the admin token removes the audio from
storage, purges any CDN copy, and deletes the grades, step results and scores for that answer.

## Before the pilot starts

- Replace `apps/api/prompts/descriptors/ielts_speaking_paraphrase_v1.md` with the official public
  band descriptor text, as the note at the top of that file explains. The shipped file is a paraphrase.
- Optionally add a CEFR word list (`CEFR_WORDLIST_PATH`) for the above-B1 vocabulary feature; none is
  shipped because the good ones are licensed.
- Pilot audio is volunteers' voices: `data/` is gitignored and must stay off git.

## Learner memory

After each session's report, the wrap-up job updates what the tutor knows about the learner, in
one transaction that runs once per session:

- **Mistakes:** each error from the rubric, the tutor's live flags, retries and review drills is
  mapped onto the mistake list in `content/taxonomy.ts` (the rubric suggests a key; code checks it).
- **Reviews:** every practised mistake gets one FSRS-6 review (`ts-fsrs`, retention 0.85, no
  same-day steps). A mistake counts as fixed after three good reviews with stability of 21 days.
- **Skills and level:** a small Elo step per observed skill; cohort averages stand in for a new
  learner once a cohort has 50 learners. The level moves at most one step per learner day.
- **Facts:** without a key nothing is remembered. With `GEMINI_API_KEY`, one call proposes facts;
  code keeps only those quoted from the learner's own words, drops sensitive ones and anything the
  learner deleted, and keeps at most 30.

The next lesson's plan is chosen by code: due reviews first (at most two), then weak skills and
topics. With a key, one short call words the opening line, with a fixed sentence as the fallback.

## Audio storage

`STORAGE_PROVIDER=local` keeps audio under `DATA_DIR/audio`. `STORAGE_PROVIDER=imagekit` uploads it
as a private file on ImageKit, served only through signed URLs that expire after 10 minutes.
ImageKit's list of accepted non-image files includes m4a but not wav, so audio is archived as m4a
(AAC, 96 kbps, mono, 16 kHz) and decoded back to WAV for scoring. Another provider such as
Cloudflare R2 fits the same `StorageProvider` interface.

Recordings follow the consent rules from the design. With the "keep my recordings" consent, audio
is deleted 90 days after its session, except a recording kept in a graded evaluation set while the
learner's "help improve the tutor" consent is on. Without it, audio is only held in a temporary
folder until the answer is scored, and anything left there is deleted after a day. The
`audio_retention` job runs every hour and deletes in batches of 500.

## Reminders and notifications

Two hourly jobs send reminders, never during a learner's quiet hours:

- **Practice reminders** (`practice_reminders`): a learner who picks a reminder time in Account gets
  one notification at that hour of their own day, only on days they haven't practised yet, with the
  number of reviews waiting.
- **Trial reminders** (`trial_reminders`): two days before a free trial turns into a paid plan, the
  learner gets an email and a notification with the date and the price, and where to cancel.

Each reminder is sent at most once, recorded in `notification_log`. Email goes through Resend when
`RESEND_API_KEY` is set. Phone notifications go through Firebase Cloud Messaging when
`FCM_SERVICE_ACCOUNT_JSON` is set; without either, the message is logged instead.

To set up FCM: in the Firebase console, add the Android and iOS apps with the same ids as the phone
app, upload the APNs key under Cloud Messaging for iOS, then create a service account key under
Project settings, Service accounts. Put the whole JSON file (or the file base64-encoded) in
`FCM_SERVICE_ACCOUNT_JSON` for the API and the worker. Tokens that Firebase reports as no longer
valid are removed automatically.

## Payments and the admin console

Plans live in the `plans` table: Free (10 minutes a month) and Plus, monthly or yearly, with Indian
prices for learners in India (₹499 a month, ₹3,999 a year) and US dollar prices elsewhere ($9.99,
$79.99). These prices are placeholders; change them in the table and in Stripe and the stores together.

- **Web:** Stripe Checkout for new subscriptions and the Stripe customer portal for changes and
  cancelling. Turn on Smart Retries (Billing > Revenue recovery) so failed renewals are retried.
- **iPhone:** StoreKit 2. The app sends the signed transaction to `POST /v1/billing/iap`, with the
  learner's id as `appAccountToken`. Set App Store Server Notifications (Version 2) to
  `https://<api>/webhooks/apple`.
- **Android:** Play Billing. The app sends the purchase token to `POST /v1/billing/iap`, with the
  learner's id as `obfuscatedExternalAccountId`. Real-time developer notifications arrive at
  `POST /webhooks/google_play` through an authenticated Pub/Sub push subscription.

Every provider event is checked (signature, certificate chain or signed token), stored once, and
applied by one state machine, so a duplicate or out-of-order event changes nothing. A learner whose
renewal fails keeps their minutes through the provider's retries and a further `BILLING_GRACE_DAYS`,
then moves to Free with their data kept.

The admin console's API (`/admin`) needs a staff role (`support`, `grader` or `admin`, set in
`users.role`) and two-factor sign-in. Approving a release also needs the second factor within the
last 15 minutes. Support staff can look up learners, grant minutes and refund up to ₹1,000 (or about
$12); larger refunds, costs, config, releases and disputes need an admin; graders only see the blind
grading queue. Every change writes an audit row in the same transaction.

In the web app, learners see their plans at `/plans` (linked from Account and the sidebar). Choosing a
plan opens Stripe Checkout, which comes back to `/account?billing=success`; a card plan is changed or
cancelled on Stripe's portal, and a plan bought on a phone points to that phone's store. The phone
app has the same Plans page; there it sells through the App Store or Google Play and has Restore
purchases (see `apps/mobile/README.md` for the store setup).

The staff console is the same web app at `/admin`. Staff sign in with Google, then with an
authenticator app (turn on **Authentication > Multi-factor > TOTP** in Supabase; the console walks a
new staff member through scanning the QR code). It shows only the pages the role allows:

| Page      | Who            | What                                                                    |
| --------- | -------------- | ----------------------------------------------------------------------- |
| Learners  | support, admin | search, plan and minutes, give extra minutes, refund card payments      |
| Grading   | grader, admin  | blind grading, one answer at a time, with the AI score hidden           |
| Disputes  | admin          | uphold or reject a learner's challenge, with a note                     |
| Releases  | admin          | propose, approve (asks for a fresh code) and roll back                  |
| Settings  | admin          | edit `app_config` as JSON, with a reason, caught if someone saved first |
| Costs     | admin          | provider spend by provider, day or kind, and learners over budget       |
| Audit log | admin          | every staff change with the before and after                            |

To make someone staff, set their role once they have signed in: `update users set role = 'admin'
where email = 'you@example.com';`.

## Monitoring

Every log line is JSON with `request_id`, and `session_id` and `user_id_hash` (the first 12 hex
characters of the user id's SHA-256) where they apply. Bodies, transcripts, audio keys, tokens and
emails are never logged.

**Metrics.** The API serves Prometheus metrics at `GET /metrics`. Set `METRICS_TOKEN` and scrape with
`Authorization: Bearer <token>`; without a token the endpoint is open in development and turned off in
production. The worker has no HTTP server, so set `METRICS_PORT` (for example 9464) to give it one for
its own counters. The voice agent sends its measurements to the API, so one scrape covers lessons too.

| Metric                                                      | Where it comes from                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| `tutor_first_audio_ms{hop,mode,variant,region}`             | the agent's per-turn hops (`eot`, `stt`, `llm_ttft`, `tts_ttfb`, `e2e`)   |
| `tutor_turns_total`, `tutor_turn_cutoff_total`              | tutor turns, and the ones the learner talked over within 1.5 s of pausing |
| `provider_errors_total`, `provider_fallback_total`          | pipeline errors and switches to a fallback provider, from the agent       |
| `agent_rooms_active{agent}`                                 | lessons live now, by agent pool (from the database)                       |
| `job_oldest_running_seconds{workflow}`                      | the oldest workflow run still running (from `job_runs`)                   |
| `outbox_undispatched`, `outbox_oldest_undispatched_seconds` | events not yet sent to the job queue                                      |
| `score_pending_total`, `answers_scored_24h_total`           | answers unscored after 15 minutes, and the day's answers                  |
| `webhook_failures_total`, `webhook_events_failing`          | payment webhooks that failed verification or processing                   |
| `ai_cost_usd_total{provider,kind,plan}`                     | provider cost as it is written to the usage ledger                        |
| `user_month_cost_ratio_max{plan}`                           | the highest learner cost this month as a share of their plan price        |
| `workflow_failures_total`, `http_request_duration_seconds`  | jobs that failed every retry; request time by route template              |

The database gauges are read at scrape time (cached for 10 seconds), so every API replica reports the
same value; dashboards should take the `max`. Alert rules for all of these, with the LLD's thresholds,
are in `ops/prometheus/alerts.yml`. Two of them need your numbers: the agent pool's tested capacity
and the daily cost forecast.

Four Grafana dashboards (Live quality, Scoring health, Eval and release, Business) are in
`ops/grafana`, with provisioning files and the read-only database role they need; its README says how
to load them.

**Error reports.** With `SENTRY_DSN` set, the API, the worker and the agent send unexpected errors to
Sentry: 500s with the route, request, session and hashed user ids; workflows that failed every retry;
outbox rows stuck for 20 attempts; and lessons that hit an unrecoverable pipeline error. The SDK is
set to collect no user details, headers, cookies, bodies, query strings or local variables, and each
event is scrubbed again before it is sent.

**Costs.** Every provider call lands in the usage ledger with its unit cost: the agent reports the live
lesson's LLM tokens, speech seconds and voice characters with each heartbeat and at the end, and the
worker writes what scoring an answer, the lesson planner and the memory curator used. Voice seconds are
priced as LiveKit agent minutes. A nightly job (01:30 IST) adds each day up by provider, kind and plan in
`cost_daily`, and `ai_cost_usd_total` feeds the daily cost alert. The prices are list-price estimates in
`apps/api/src/modules/usage/prices.ts`; to change one without a deploy, set app_config
`usage:unit_costs_usd` to a JSON object such as `{"google:gemini-2.5-flash:llm_out_tok": 0.0000025}`
(provider, model prefix or `*`, kind). A provider the table doesn't know is still counted, with no cost.

**Releases.** A proposed release starts in `gating`: approval waits for the offline eval gate, whose
result the API checks itself (a proposer can't attach one). For a prompt, setting or policy release the
agent's gate runner replays up to 200 recent answers (from learners who allowed model improvement) and
12 built-in personas through the stable and candidate prompts, has a judge model grade every reply, and
posts both sets of metrics; the gate fails if the candidate's pass rate or correct-correction rate drops
by more than 2 points, its cost per minute rises over 10%, or any reply is unsafe, and errors with fewer
than 50 judged replies. Run it on a schedule (every 15 minutes, say) from the agent image:
`node dist/src/gate/main.js` (`npm run gate` in development), with `API_BASE_URL`,
`INTERNAL_SERVICE_SECRET` and `GOOGLE_API_KEY` (`GATE_JUDGE_MODEL` picks the judge, default
`gemini-2.5-flash`). A calibration release is gated from the scoring harness:
`npm run eval -- --split locked --baseline <stable report> --gate-release <release id> --api <API URL>`
(within-half agreement may drop by at most 10 points, and the harness's own checks must pass). A release
with no gate result after a day becomes `gate_error`; `OPS_ALERT_EMAIL` hears every gate result.

An approved calibration release runs in shadow for 7 days instead of a canary. Every live answer is
scored by stable and by the candidate; the candidate's row has its own engine version and status
`superseded`, so learners see only stable scores, and because the transcript, pronunciation and rubric
results are stored per answer only the calibration step runs again (no provider calls). Its new version
is the model ids that `npm run calibrate` prints (`cal_fc_…,cal_lr_…`), and the model files must be in
`CALIBRATION_DIR`, which the API and the worker share. 5% of shadow-scored answers with kept audio from
learners who allowed model improvement go to the Grading page. The hourly `shadow_guard` job records the
mean shift from stable per criterion and both versions' agreement with those grades; after 7 days it
promotes the release (`live.json` points at its models and every process reads it within 5 minutes)
when every criterion moved less than a quarter band on average and its agreement within half a band is
at least stable's, and rolls it back otherwise. With fewer than 100 scored or 30 graded answers it stays
in shadow and emails `OPS_ALERT_EMAIL` once. Earlier answers keep their scores; rescore them with
`npm run score -- --all` if you want old reports on the new calibration.

Any other approved release goes to a canary share of learners (sticky by learner). Every hour
the `canary_guard` job compares the canary with stable sessions in the same modes, from the start of
the canary: score disputes, lessons left in the first two minutes, thumbs down on a lesson, "that wasn't
wrong" on corrections and cut-offs, each with a sequential test that stays valid however often it looks
(α 0.01 per guard, each learner counted once), plus first-audio p95 over 110% of stable two hours running,
cost per minute over 110%, and any confirmed safety failure. A breach rolls the release back at once,
writes the reason to the audit log and emails `OPS_ALERT_EMAIL`; after 7 clean days and 300 canary
lessons the release is promoted and becomes the stable config. The thresholds are in
`apps/api/src/modules/releases/guard.ts`. Learners rate a finished lesson with
`PUT /v1/sessions/:id/rating` (`{"helpful": true}`).

Every night at 02:00 IST the `nightly_eval` job reads 5% of yesterday's finished lessons (at most 400,
only from learners who allowed model improvement) and has an evaluator model check each tutor reply
against the rules: short turns, honest about being an AI, on task, one correction at a time, the
learner's chosen English kept, the mode's rules, and safety. Results go to `eval_findings` and the
`eval_findings_total` metric by release variant, so a canary that drifts shows up the next morning. A
failed safety check waits on the admin console's Findings page, where an admin reads the lesson and
confirms or dismisses it; only a confirmed one counts for the canary guard's safety rollback.
`EVAL_LLM_MODEL` picks the evaluator (default `gemini-2.5-flash`), and without the worker's
`GEMINI_API_KEY` the job does nothing.

Every Monday at 03:30 IST the `propose_changes` job looks back over the week. It groups failed checks
(confirmed ones only, for safety) by lesson type, and learners' thumbs-down on corrections by lesson
type and reason, again only from learners who allowed model improvement. For each group of 5 or more
(at most 5 groups a week) the same evaluator model drafts one small fix: a prompt edit for a failed
check, or a correction-policy change for disliked corrections. Each draft appears at the top of the
admin console's Releases page with the problem, a few examples and the suggested edit, and
`OPS_ALERT_EMAIL` gets one email listing them. Nothing reaches learners from a draft: an admin makes
the new prompt version in the prompt store (or edits the policy JSON), enters it on the draft and sends
it to the eval gate, or dismisses it with a reason. Without a model the drafts still list the evidence,
with no suggested edit. A prompt release's new version is the prompt's version number, such as `4`.

**Traces.** The API, the worker and the agent write OpenTelemetry spans and send them when
`OTLP_TRACES_URL` (Grafana Tempo) or the Langfuse keys are set; without either, tracing costs nothing.
A lesson's trace id is its session id written as 32 hex digits, so a learner's complaint leads straight
to the lesson's trace.

| Span                                            | Written by | What it holds                                                                         |
| ----------------------------------------------- | ---------- | ------------------------------------------------------------------------------------- |
| `session` (`session.resume` after a reconnect)  | agent      | hashed user id, mode, release variant, prompt name and version, region, end reason    |
| `turn.{idx}`                                    | agent      | `eot_ms`, `llm_ttft_ms`, `tts_ttfb_ms`, `e2e_ms`, interrupted, STT and LLM provider   |
| `llm.call`                                      | both       | model, prompt name and version, input, cached and output tokens                       |
| `score_answer`, `session_wrapup` and other jobs | worker     | linked to the lesson; attempt, engine or report version, one `score.*` child per step |
| `GET /v1/me` and every other request            | API        | route template, status, hashed user id; linked to the lesson for session routes       |

Langfuse receives only the `llm.call` spans, grouped by session and hashed user; deleting an account
deletes that learner's Langfuse traces too. Tempo keeps everything for as long as its retention is set
(set it to 30 days, as the privacy table says). Spans never hold what a learner said, a prompt's text or
a model's reply. LiveKit's own built-in telemetry is not turned on, because its spans can carry
transcripts.

**Product events.** With `POSTHOG_API_KEY` set, the worker sends PostHog one event per lesson
milestone. Each event comes from the same outbox row as the change it describes, so an event is never
sent for a change that rolled back, and the row id is the event's id, so a row sent twice counts once.
The person is the 12-character hash of the user id that the logs use, GeoIP is off, and no event carries
an email, a name or anything the learner said. Deleting an account deletes the learner's PostHog person
and events too, when the personal key and project id are set.

| Event                               | When                                                       | Properties                                |
| ----------------------------------- | ---------------------------------------------------------- | ----------------------------------------- |
| `lesson_started`                    | a lesson is created                                        | session, mode, release variant, device    |
| `lesson_ended` / `lesson_abandoned` | the lesson closes; abandoned when the learner left mid-way | session, mode, end reason, scored answers |
| `report_ready` / `report_partial`   | the report is written                                      | session, report version                   |
| `score_disputed`                    | the learner disputes a score                               | session                                   |
| `correction_feedback`               | thumbs up or "that wasn't wrong" on a correction           | session, helpful, reason                  |
| `subscription_changed`              | a plan starts, renews, lapses or ends                      | store, from, to, plan, kind               |
| `consent_withdrawn`                 | the learner withdraws a consent                            | which consent                             |

## API

| Method and path                   | Who             | What                                                               |
| --------------------------------- | --------------- | ------------------------------------------------------------------ |
| `GET /healthz`                    | anyone          | liveness                                                           |
| `GET /metrics`                    | scrape token    | Prometheus metrics (see Monitoring)                                |
| `GET /v1/pilot/config`            | anyone          | consent version, accent groups, questions                          |
| `POST /v1/pilot/items`            | recorder, admin | multipart upload (`audio` + metadata), `Idempotency-Key` supported |
| `GET /v1/pilot/items`             | admin           | every answer with who has graded it                                |
| `GET /v1/pilot/queue`             | grader          | this trainer's ungraded answers, blind                             |
| `GET /v1/pilot/items/:id/audio`   | grader, admin   | the recording (redirect to a signed URL, or the bytes)             |
| `POST /v1/pilot/items/:id/labels` | grader          | `{fc, lr, gra, pron, note?}` in half bands                         |
| `POST /v1/pilot/items/:id/score`  | admin           | score now (`?force=true` reruns every provider)                    |
| `DELETE /v1/pilot/items/:id`      | admin           | delete an answer and everything linked to it                       |

Learner routes (`/v1`, a Supabase sign-in token as `Authorization: Bearer`):

| Method and path                                | What                                                           |
| ---------------------------------------------- | -------------------------------------------------------------- |
| `GET /v1/me`, `PATCH /v1/me/profile`           | the learner, their profile, plan and minutes left              |
| `POST /v1/me/consents`                         | grant or withdraw audio storage, training or marketing consent |
| `POST /v1/me/push-tokens`                      | register a device for notifications                            |
| `POST /v1/me/export`, `GET /v1/me/exports/:id` | a copy of everything we hold, ready within minutes             |
| `DELETE /v1/me`                                | delete the account (`{"confirm": "DELETE"}`)                   |
| `GET /v1/home`, `GET /v1/progress`             | the home screen and progress over time                         |
| `GET /v1/lessons/next`, `GET /v1/placement`    | the next lesson plan and the placement result                  |
| `POST /v1/sessions`                            | start a live session: a LiveKit room and a join token          |
| `GET /v1/sessions`, `GET /v1/sessions/:id`     | session history and one session                                |
| `POST /v1/sessions/:id/end`                    | end a session                                                  |
| `GET /v1/sessions/:id/report`                  | the report (202 while it is being written)                     |
| `GET /v1/sessions/:id/turns/:idx/audio`        | play back one of the learner's answers                         |
| `POST /v1/disputes`                            | question a score; a reviewer looks at it                       |
| `POST /v1/turns/:id/corrections/:idx/feedback` | mark a correction as helpful or wrong                          |
| `GET /v1/me/memory`                            | everything remembered: facts, mistakes, skills and settings    |
| `PATCH`, `DELETE /v1/me/memory/facts/:id`      | rewrite or delete a remembered fact; it isn't learned back     |
| `PATCH /v1/me/settings/learning`               | correction strictness, review spacing, fact memory on or off   |
| `GET /v1/reviews/due`                          | mistakes due for review today (the learner's 4 a.m. day)       |

Agent routes (`/internal/sessions/:id/…`, the service token the API hands the agent): `bootstrap`,
`turns/:idx/audio`, `turns`, `heartbeat`, `events`, `signals` (health counts for metrics), `end`. LiveKit posts room events to
`POST /webhooks/livekit`. `POST` routes that create things accept an `Idempotency-Key` header.

Billing routes: `GET /v1/billing/plans`, `POST /v1/billing/checkout` (Stripe Checkout),
`POST /v1/billing/portal` (Stripe customer portal), `POST /v1/billing/iap` (link an App Store or Play
purchase), and `POST /webhooks/stripe`, `/webhooks/apple`, `/webhooks/google_play`.

Admin routes (`/admin`, staff role and two-factor): `GET /me`; `GET /users?q=`, `GET /users/:id`,
`POST /users/:id/grant-minutes`; `POST /refunds`; `GET /costs`; `GET /config`, `GET`/`PUT /config/:key`
(with `expected_version`); `GET`/`POST /releases`, `POST /releases/:id/approve`, `/rollback`;
`GET /grading/next`, `GET /grading/:id/audio`, `POST /grading/:id`; `GET /disputes`,
`POST /disputes/:id/resolve`; `GET /audit?target=`.

Errors share one shape: `{"error": {"code", "message", "retryable", "request_id"}}`.

## Backups

- **Database:** turn on point-in-time recovery in Supabase (a paid add-on; it keeps 7 days). On top of
  it, run `ops/backup/backup-db.sh` weekly from a machine you control, with `BACKUP_DATABASE_URL` and
  an encrypted `BACKUP_DIR`. `BACKUP_DATABASE_URL` is the direct connection string from Supabase's
  Connect panel (or the session pooler on port 5432), because `pg_dump` and `pg_restore` need one
  session and the transaction pooler on port 6543 won't do; the script refuses port 6543. It keeps
  the newest 4 weekly dumps (`KEEP`), so a deleted account leaves the backups within a month; say so
  in the privacy policy. Restore with
  `pg_restore --no-owner --dbname "$BACKUP_DATABASE_URL" ai-tutor-<date>.dump` into an empty database.
- **Audio and exports:** turn on versioning or a lifecycle rule in the storage account (ImageKit or
  R2) so a mistaken delete can be undone for a few days. Graded sets are not copied elsewhere: a
  second copy would also have to be deleted when a learner withdraws consent or deletes the account.
- **Payments:** the nightly `reconcile_billing` job compares subscriptions with each store. Matching
  Stripe payouts against payments is a monthly check in the Stripe dashboard (Balance, Payouts) for
  now.

## Docker

```bash
docker build -f apps/api/Dockerfile -t ai-tutor-api .
docker run -p 8080:8080 --env-file apps/api/.env -v "$PWD/pilot-data:/app/apps/api/data" ai-tutor-api
```

The image includes ffmpeg, which the API needs to convert browser recordings.

```bash
docker build -f apps/agent/Dockerfile -t ai-tutor-agent .
docker run --env-file apps/agent/.env ai-tutor-agent
```

The agent image downloads the VAD and turn detector model files while it builds.
