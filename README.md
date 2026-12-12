# AI English speaking tutor

An AI tutor that scores IELTS-style spoken English answers and helps learners improve.

This first module is the **band scoring test**: the offline pipeline that turns one recorded answer
into four IELTS Speaking criterion bands, the harness that checks those bands against blind grades
from trained examiners, and the pages used to collect and grade the 50-answer pilot set. Until the
harness says the scorer agrees with humans often enough, no overall band is shown to anyone.

## What's in the repo

```
apps/
  api/      Node 22 + Express 5 + TypeScript: scoring pipeline, pilot API, command-line tools
    src/modules/assessment/   transcribe → pronounce → features → rubric → calibrate, session bands
    src/modules/evals/        agreement metrics, the scoring gate, calibration fitting, reports
    src/modules/pilot/        pilot answers, blind grades, consent, file-based store
    src/modules/storage/      audio storage behind one interface: local disk or ImageKit
    src/modules/payments/     the seam for Stripe (interface only; not part of this module)
    prompts/                  rubric prompt and band descriptors (versioned by content hash)
    test/                     vitest suite; every provider is mocked, no keys needed
  web/      React (Vite): record, upload and blind-grading pages for the pilot
  mobile/   reserved for the React Native CLI learner app (not started)
```

## Quick start (no keys needed)

Needs Node 22 and ffmpeg (`brew install ffmpeg`, `sudo apt install ffmpeg`, or `winget install ffmpeg`).

```bash
npm install
npm test            # the API and web test suites
npm run lint && npm run typecheck && npm run build
```

Run the pilot tools locally:

```bash
cp apps/api/.env.example apps/api/.env      # then set ADMIN_TOKEN, RECORDER_TOKEN and GRADER_TOKENS
npm run dev                                 # API on http://localhost:8080
npm run dev:web                             # pages on http://localhost:5173
```

Make each access code long and random, for example with `openssl rand -hex 24`. Recording and
grading work without any provider key; scoring needs the keys below.

## Keys and accounts

All keys come from environment variables (`apps/api/.env` locally, the host's secret settings in
production). `.env` is gitignored; `apps/api/.env.example` lists every setting.

| Setting                                         | What it's for                                         | Needed for                  |
| ----------------------------------------------- | ----------------------------------------------------- | --------------------------- |
| `DEEPGRAM_API_KEY`                              | Deepgram speech to text, Nova-3 pre-recorded          | scoring                     |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`       | Azure AI Speech, Pronunciation Assessment             | scoring                     |
| `GEMINI_API_KEY`                                | Gemini rubric scoring and the answer-relevance check  | scoring                     |
| `OPENAI_API_KEY`                                | OpenAI as the rubric fallback                         | optional                    |
| `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT` | private audio storage on ImageKit                     | `STORAGE_PROVIDER=imagekit` |
| `ADMIN_TOKEN`                                   | the founder: list, score and delete answers           | pilot                       |
| `RECORDER_TOKEN`                                | the recording page                                    | pilot                       |
| `GRADER_TOKENS`                                 | one code per trainer, `trainer_a:code,trainer_b:code` | pilot                       |

A missing key fails at the step that needs it, with the setting's name in the message; nothing
falls back silently.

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
   calls, only the bands change).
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

## Audio storage

`STORAGE_PROVIDER=local` keeps audio under `DATA_DIR/audio`. `STORAGE_PROVIDER=imagekit` uploads it
as a private file on ImageKit, served only through signed URLs that expire after 10 minutes.
ImageKit's list of accepted non-image files includes m4a but not wav, so audio is archived as m4a
(AAC, 96 kbps, mono, 16 kHz) and decoded back to WAV for scoring. Another provider such as
Cloudflare R2 fits the same `StorageProvider` interface.

## API

| Method and path                   | Who             | What                                                               |
| --------------------------------- | --------------- | ------------------------------------------------------------------ |
| `GET /healthz`                    | anyone          | liveness                                                           |
| `GET /v1/pilot/config`            | anyone          | consent version, accent groups, questions                          |
| `POST /v1/pilot/items`            | recorder, admin | multipart upload (`audio` + metadata), `Idempotency-Key` supported |
| `GET /v1/pilot/items`             | admin           | every answer with who has graded it                                |
| `GET /v1/pilot/queue`             | grader          | this trainer's ungraded answers, blind                             |
| `GET /v1/pilot/items/:id/audio`   | grader, admin   | the recording (redirect to a signed URL, or the bytes)             |
| `POST /v1/pilot/items/:id/labels` | grader          | `{fc, lr, gra, pron, note?}` in half bands                         |
| `POST /v1/pilot/items/:id/score`  | admin           | score now (`?force=true` reruns every provider)                    |
| `DELETE /v1/pilot/items/:id`      | admin           | delete an answer and everything linked to it                       |

Errors share one shape: `{"error": {"code", "message", "retryable", "request_id"}}`.

## Docker

```bash
docker build -f apps/api/Dockerfile -t ai-tutor-api .
docker run -p 8080:8080 --env-file apps/api/.env -v "$PWD/pilot-data:/app/apps/api/data" ai-tutor-api
```

The image includes ffmpeg, which the API needs to convert browser recordings.
