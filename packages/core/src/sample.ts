import type {
  BillingPlan,
  BillingPlans,
  Caption,
  LiveHandlers,
  LiveTransport,
  Me,
  MemoryView,
  ProgressPoint,
  Report,
  SessionSummary,
  TutorUi,
} from "./index";
import { FakeServer, me as sampleMe } from "./testing";

/**
 * Sample data for the click-through previews of the web and phone apps: an in-memory API with a learner,
 * lessons, reports, memory and progress, and a scripted live lesson in place of the voice connection.
 * Each call makes a separate world, so two previews on one page don't share state.
 */
export function createSampleWorld(opts: { me?: (m: Me) => Me } = {}) {
  const DAY = 86_400_000;
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  let current: Me = sampleMe(
    {
      plan: { code: "free", status: "active", provider: null, period_end: null },
      minutes: {
        remaining_seconds: 420,
        used_seconds: 180,
        allowance_seconds: 600,
        period_end: iso(now + 20 * DAY),
      },
    },
    { exam_date: iso(now + 45 * DAY).slice(0, 10), target_band: 7 },
  );

  const PLANS: BillingPlan[] = [
    {
      code: "plus_month_in",
      name: "Plus",
      price_minor: 49_900,
      interval: "month",
      voice_minutes: 300,
      mock_tests: 8,
    },
    {
      code: "plus_year_in",
      name: "Plus, yearly",
      price_minor: 399_900,
      interval: "year",
      voice_minutes: 3_600,
      mock_tests: 96,
    },
  ].map((p) => ({
    ...p,
    interval: p.interval as "month" | "year",
    currency: "INR",
    features: {},
    stripe: true,
    // Store ids shaped like the ones set up in App Store Connect and Play Console (see apps/mobile).
    apple_product_id: `com.aitutor.${p.code.replace(/_/g, ".")}`,
    google_product_id: `${p.code.replace(/_/g, ".")}`,
  }));
  let subscription: { code: string; end: number; provider: "stripe" | "apple" | "google_play" } | null = null;
  const billing = (): BillingPlans => ({
    region: "IN",
    current: subscription
      ? {
          plan_code: subscription.code,
          provider: subscription.provider,
          status: "active",
          period_end: iso(subscription.end),
          cancel_at: null,
          can_manage_on_web: subscription.provider === "stripe",
        }
      : null,
    plans: PLANS,
  });

  const QUESTIONS = [
    "Let's talk about where you live. Do you live in a house or an apartment?",
    "What do you like most about your neighbourhood?",
    "Do you think cities will become more crowded in the future? Why?",
  ];

  function report(id: string, mode: SessionSummary["mode"], band: number): Report {
    const r = (b: number): [number, number] => [b - 0.5, b + 0.5];
    return {
      session_id: id,
      mode,
      speaking_seconds: 612,
      scored_seconds: 540,
      overall: { band, range: r(band), public: true },
      criteria: {
        fc: { band: band + 0.5, range: r(band + 0.5) },
        lr: { band, range: r(band) },
        gra: { band: band - 0.5, range: r(band - 0.5) },
        pron: { band, range: r(band) },
      },
      answers: [
        {
          turn_id: `${id}-t1`,
          idx: 1,
          part: 1,
          question: QUESTIONS[0]!,
          transcript:
            "I live in an apartment in Pune with my family. It is on the fourth floor and we have a small balcony where my mother grows plants.",
          status: "done",
          bands: { fc: band + 0.5, lr: band, gra: band, pron: band },
          flags: [],
          corrections: [],
        },
        {
          turn_id: `${id}-t2`,
          idx: 2,
          part: 1,
          question: QUESTIONS[1]!,
          transcript:
            "The thing I like most is that everything is near. There is many shops and a park where I am going for walk every evening.",
          status: "done",
          bands: { fc: band, lr: band, gra: band - 1, pron: band },
          flags: [],
          corrections: [
            {
              quote: "There is many shops",
              fix: "There are many shops",
              category: "subject-verb agreement",
              kind: "error",
              severity: "major",
              mistake_key: "sva_there_is",
            },
            {
              quote: "I am going for walk every evening",
              fix: "I go for a walk every evening",
              category: "present simple for habits",
              kind: "error",
              severity: "minor",
              mistake_key: "habit_present_simple",
            },
          ],
        },
        {
          turn_id: `${id}-t3`,
          idx: 3,
          part: 3,
          question: QUESTIONS[2]!,
          transcript:
            "Yes, I believe cities will get more crowded, mainly because jobs are concentrated there. However, remote work might slow this trend down, since people can live in smaller towns and still earn well.",
          status: "done",
          bands: { fc: band + 0.5, lr: band + 0.5, gra: band, pron: band },
          flags: [],
          corrections: [
            {
              quote: "slow this trend down",
              fix: "slow this trend",
              category: "conciseness",
              kind: "style",
              severity: "minor",
            },
          ],
        },
      ],
      unscored_answers: 0,
      failed_answers: 0,
    };
  }

  const sessions: SessionSummary[] = [
    [1, "ielts_coach", 6.5],
    [4, "ielts_mock", 6],
    [8, "everyday", 6],
    [13, "placement", 5.5],
  ].map(([days, mode], i) => ({
    id: `s${i + 1}`,
    mode: mode as SessionSummary["mode"],
    status: "ended",
    end_reason: "completed",
    billable_s: 600,
    created_at: iso(now - (days as number) * DAY),
    started_at: iso(now - (days as number) * DAY),
    ended_at: iso(now - (days as number) * DAY + 600_000),
    report_status: "ready",
  }));
  const bands: Record<string, number> = { s1: 6.5, s2: 6, s3: 6, s4: 5.5 };

  const progress = (): ProgressPoint[] =>
    [...sessions]
      .reverse()
      .filter((s) => bands[s.id] !== undefined)
      .map((s) => {
        const b = bands[s.id]!;
        return {
          session_id: s.id,
          mode: s.mode,
          at: s.created_at,
          overall: b,
          range: [b - 0.5, b + 0.5] as [number, number],
          criteria: { fc: b + 0.5, lr: b, gra: b - 0.5, pron: b },
          scored_seconds: 540,
        };
      });

  let memory: MemoryView = {
    facts: [
      {
        id: "f1",
        kind: "personal",
        text: "Lives in Pune with family, in a fourth-floor apartment",
        quote: "I live in an apartment in Pune with my family",
        confidence: 0.92,
        created_at: iso(now - DAY),
      },
      {
        id: "f2",
        kind: "goal",
        text: "Wants band 7 for a master's application in Canada",
        quote: null,
        confidence: 0.88,
        created_at: iso(now - 8 * DAY),
      },
      {
        id: "f3",
        kind: "interest",
        text: "Plays cricket on Sundays",
        quote: "on Sundays I play cricket with my friends",
        confidence: 0.81,
        created_at: iso(now - 4 * DAY),
      },
    ],
    mistakes: [
      {
        key: "sva_there_is",
        description: '"There is" with plural nouns',
        status: "practising",
        occurrences: 5,
        example: { said: "There is many shops", better: "There are many shops" },
        last_seen_at: iso(now - DAY),
        next_review_at: iso(now + DAY),
      },
      {
        key: "habit_present_simple",
        description: "Present continuous for habits",
        status: "open",
        occurrences: 3,
        example: { said: "I am going for walk every evening", better: "I go for a walk every evening" },
        last_seen_at: iso(now - DAY),
        next_review_at: iso(now),
      },
      {
        key: "articles_a",
        description: 'Missing "a" before singular nouns',
        status: "fixed",
        occurrences: 7,
        example: { said: "I have big family", better: "I have a big family" },
        last_seen_at: iso(now - 9 * DAY),
        next_review_at: null,
      },
    ],
    skills: [
      { skill: "past_tenses", label: "Past tenses", mastery: 0.72, observations: 14 },
      { skill: "linking", label: "Linking words", mastery: 0.58, observations: 9 },
      { skill: "conditionals", label: "Conditionals", mastery: 0.41, observations: 6 },
      { skill: "topic_vocab_city", label: "Vocabulary: cities and housing", mastery: 0.65, observations: 8 },
    ],
    settings: { strictness: 1, desired_retention: 0.9, remember_facts: true, level: "B2" },
    due_reviews: 2,
  };

  // A silent half-second WAV, so the "play my answer" button has something to play.
  function silentWav(): string {
    const n = 4000;
    const b = new DataView(new ArrayBuffer(44 + n));
    const w = (o: number, s: string) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF");
    b.setUint32(4, 36 + n, true);
    w(8, "WAVEfmt ");
    b.setUint32(16, 16, true);
    b.setUint16(20, 1, true);
    b.setUint16(22, 1, true);
    b.setUint32(24, 8000, true);
    b.setUint32(28, 8000, true);
    b.setUint16(32, 1, true);
    b.setUint16(34, 8, true);
    w(36, "data");
    b.setUint32(40, n, true);
    for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
    let s = "";
    new Uint8Array(b.buffer).forEach((x) => (s += String.fromCharCode(x)));
    return `data:audio/wav;base64,${btoa(s)}`;
  }

  let nextSession = 5;
  const reportReadyAt = new Map<string, number>();

  const server = new FakeServer()
    .on("GET /v1/me", () => ({ body: current }))
    .on("PATCH /v1/me/profile", (c) => {
      const p = c.body as Record<string, unknown>;
      const { display_name, timezone, country, target_variety, reminder_hour, ...profile } = p;
      current = {
        ...current,
        ...(display_name !== undefined ? { display_name: display_name as string } : {}),
        ...(timezone !== undefined ? { timezone: timezone as string } : {}),
        ...(country !== undefined ? { country: country as string } : {}),
        ...(target_variety !== undefined ? { target_variety: target_variety as Me["target_variety"] } : {}),
        ...(reminder_hour !== undefined ? { reminder_hour: reminder_hour as number | null } : {}),
        profile: { ...current.profile, ...(profile as Partial<Me["profile"]>) },
      };
      return { body: current };
    })
    .on("POST /v1/me/consents", (c) => {
      const { kind, granted } = c.body as { kind: keyof Me["consents"]; granted: boolean };
      current = { ...current, consents: { ...current.consents, [kind]: granted } };
      return { status: 201, body: { ok: true } };
    })
    .on("GET /v1/home", () => {
      // The newest lesson that has ended, as the real API answers: a lesson just finished shows first.
      const last = sessions.find((x) => x.status === "ended");
      return {
        body: {
          me: current,
          last_report: last
            ? {
                session_id: last.id,
                status: last.report_status ?? "pending",
                overall:
                  last.report_status === "ready"
                    ? report(last.id, last.mode, bands[last.id] ?? 6).overall
                    : null,
                at: last.created_at,
              }
            : null,
          streak_days: 4,
          due_reviews: memory.due_reviews,
          now: iso(Date.now()),
        },
      };
    })
    .on("GET /v1/lessons/next", (c) => {
      const mode = new URL(`http://x${c.path}`).searchParams.get("mode") ?? "ielts_coach";
      return {
        body: {
          mode,
          minutes: mode === "ielts_mock" ? 14 : 10,
          objectives: ['Use "there are" with plural nouns', "Give a reason and an example in each answer"],
          questions: mode === "ielts_mock" ? 12 : 6,
          reviews: 2,
          target_structures: ["there is / there are", "present simple for habits"],
          intro_line: "Last time you told me about Pune. Today let's talk about your neighbourhood.",
        },
      };
    })
    .on("GET /v1/placement", {
      body: { placement: { cefr: "B2", band: 6, created_at: sessions[3]!.created_at } },
    })
    .on("POST /v1/sessions", (c) => {
      const { mode } = c.body as { mode: SessionSummary["mode"] };
      const id = `s${nextSession++}`;
      const s: SessionSummary = {
        id,
        mode,
        status: "live",
        end_reason: null,
        billable_s: 0,
        created_at: iso(Date.now()),
        started_at: iso(Date.now()),
        ended_at: null,
        report_status: "pending",
      };
      sessions.unshift(s);
      return {
        status: 201,
        body: {
          session: s,
          livekit: { url: "wss://demo", room: id, token: id, expires_at: iso(Date.now() + 3_600_000) },
          plan: { minutes: 10, questions: 3, intro_line: null },
          remaining_s: current.minutes.remaining_seconds,
        },
      };
    })
    .on("GET /v1/sessions", () => ({ body: { items: sessions } }))
    .on("GET /v1/progress", () => ({ body: { points: progress() } }))
    .on("GET /v1/me/memory", () => ({ body: memory }))
    .on("PATCH /v1/me/settings/learning", (c) => {
      memory = { ...memory, settings: { ...memory.settings, ...(c.body as object) } };
      return { body: memory.settings };
    })
    .on("POST /v1/disputes", { status: 201, body: { id: "d1" } })
    .on("POST /v1/me/export", { status: 202, body: { job_id: "export1" } })
    .on("GET /v1/me/exports/export1", { body: { note: "In the real app this file holds all your data." } })
    .on("DELETE /v1/me", { status: 202, body: { job_id: "u1" } })
    .on("GET /v1/billing/plans", () => ({ body: billing() }))
    .on("POST /v1/billing/checkout", (c) => {
      // The preview has no card step: choosing a plan acts as if Stripe took the payment and came back.
      activate((c.body as { plan_code: string }).plan_code, "stripe");
      return { status: 201, body: { url: "https://demo.invalid/account?billing=success" } };
    })
    .on("POST /v1/billing/iap", (c) => {
      // The preview's pretend store sends the product id as its transaction id.
      const b = c.body as { provider: "apple" | "google_play"; transaction_id?: string; product_id?: string };
      const id = b.provider === "apple" ? b.transaction_id : b.product_id;
      const plan = PLANS.find((p) => p.apple_product_id === id || p.google_product_id === id);
      if (!plan)
        return { status: 422, body: { error: { code: "unknown_product", message: "No such product" } } };
      activate(plan.code, b.provider);
      return { body: { plan_code: plan.code } };
    })
    .on("POST /v1/billing/portal", { status: 201, body: { url: "https://demo.invalid/plans" } });

  function activate(code: string, provider: "stripe" | "apple" | "google_play") {
    const plan = PLANS.find((p) => p.code === code)!;
    subscription = { code, end: now + (plan.interval === "year" ? 365 : 30) * DAY, provider };
    const allowance = Math.round(plan.voice_minutes / (plan.interval === "year" ? 12 : 1)) * 60;
    current = {
      ...current,
      plan: { code, status: "active", provider, period_end: iso(subscription.end) },
      minutes: {
        ...current.minutes,
        allowance_seconds: allowance,
        remaining_seconds: allowance - current.minutes.used_seconds,
      },
    };
  }

  /** Ends a preview lesson: its report shows as "being written" for a few seconds, then appears. */
  function finish(id: string) {
    const s = sessions.find((x) => x.id === id);
    if (s && s.status === "live") {
      Object.assign(s, {
        status: "ended",
        end_reason: "completed",
        ended_at: iso(Date.now()),
        billable_s: 120,
      });
      bands[s.id] = 6.5;
      reportReadyAt.set(s.id, Date.now() + 4000);
      const used = current.minutes.used_seconds + 120;
      current = {
        ...current,
        minutes: {
          ...current.minutes,
          used_seconds: used,
          remaining_seconds: Math.max(0, current.minutes.allowance_seconds - used),
        },
      };
    }
  }

  const ratings = new Map<string, boolean>();
  // Routes with an id in the path: the fake server matches exact paths, so wrap its fetcher.
  const fetcher: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    let m: RegExpMatchArray | null;
    if (method === "POST" && (m = u.pathname.match(/^\/v1\/sessions\/(s\d+)\/end$/))) {
      finish(m[1]!);
      return json(200, { ended: true });
    }
    if (method === "GET" && (m = u.pathname.match(/^\/v1\/sessions\/(s\d+)\/report$/))) {
      const s = sessions.find((x) => x.id === m![1]);
      if (!s) return json(404, { error: { code: "not_found", message: "No such lesson" } });
      const ready = reportReadyAt.get(s.id);
      if (ready && Date.now() < ready) return json(202, { status: "pending", report: null });
      s.report_status = "ready";
      return json(200, {
        status: "ready",
        report_version: 1,
        report: report(s.id, s.mode, bands[s.id] ?? 6),
        rating: ratings.get(s.id) ?? null,
      });
    }
    if (method === "PUT" && (m = u.pathname.match(/^\/v1\/sessions\/(s\d+)\/rating$/))) {
      const helpful = (JSON.parse(String(init?.body)) as { helpful: boolean }).helpful;
      ratings.set(m[1]!, helpful);
      return json(200, { session_id: m[1], helpful });
    }
    if (method === "GET" && /^\/v1\/sessions\/s\d+\/turns\/\d+\/audio$/.test(u.pathname))
      return json(200, { url: silentWav() });
    if (method === "POST" && /^\/v1\/turns\/[^/]+\/corrections\/\d+\/feedback$/.test(u.pathname))
      return json(200, { ok: true });
    if ((m = u.pathname.match(/^\/v1\/me\/memory\/facts\/(f\d+)$/))) {
      if (method === "DELETE") {
        memory = { ...memory, facts: memory.facts.filter((f) => f.id !== m![1]) };
        return json(200, { deleted: true });
      }
      const text = (JSON.parse(String(init?.body)) as { text: string }).text;
      memory = { ...memory, facts: memory.facts.map((f) => (f.id === m![1] ? { ...f, text } : f)) };
      return json(200, { id: m[1], text });
    }
    return server.fetcher(input, init);
  };

  /** A scripted lesson in place of the voice connection: the tutor's lines and sample answers as captions. */
  class ScriptedLesson implements LiveTransport {
    private timers: ReturnType<typeof setTimeout>[] = [];
    async connect(_url: string, sessionId: string, h: LiveHandlers) {
      const ui = (state: string, part: TutorUi["part"], extra: Partial<TutorUi> = {}): TutorUi => ({
        state,
        part,
        cue: null,
        timer: null,
        timer_ends_at: null,
        ...extra,
      });
      let t = 600;
      const at = (ms: number, f: () => void) => {
        t += ms;
        this.timers.push(setTimeout(f, t));
      };
      const say = (who: Caption["who"], text: string, ms = 2600) => {
        at(ms, () => {
          if (who === "tutor") h.onTutorSpeaking(true);
          h.onCaption({ who, text, final: true });
        });
        if (who === "tutor") at(400, () => h.onTutorSpeaking(false));
      };
      h.onStatus("live");
      h.onUi(ui("intro", null));
      say("tutor", "Hi Asha, good to see you again. Last time you told me about Pune. Ready to start?", 300);
      say("you", "Yes, I'm ready.");
      at(400, () => h.onUi(ui("p1_q", 1)));
      say("tutor", "What do you like most about your neighbourhood?");
      say("you", "There are many shops nearby, and I go for a walk in the park every evening.", 3600);
      say("tutor", 'Nice, you used "there are" correctly that time. Now let\'s move to Part 2.');
      at(800, () =>
        h.onUi(
          ui("p2_prep", 2, {
            cue: {
              text: "Describe a place in your city that you like to visit.",
              points: [
                "where it is",
                "how often you go there",
                "what you do there",
                "and explain why you like it",
              ],
            },
            timer: { name: "prep", ms: 60_000 },
            timer_ends_at: Date.now() + 60_000,
          }),
        ),
      );
      say(
        "tutor",
        "Here is your cue card. You have one minute to prepare. This preview skips ahead after a few seconds.",
        600,
      );
      at(6000, () =>
        h.onUi(
          ui("p2_long_turn", 2, {
            cue: {
              text: "Describe a place in your city that you like to visit.",
              points: [
                "where it is",
                "how often you go there",
                "what you do there",
                "and explain why you like it",
              ],
            },
            timer: { name: "talk", ms: 120_000 },
            timer_ends_at: Date.now() + 120_000,
          }),
        ),
      );
      say("tutor", "All right, please start speaking now.", 300);
      say(
        "you",
        "I'd like to talk about Aga Khan Palace, which is in the east of Pune. I go there maybe twice a year, usually when relatives visit…",
        3600,
      );
      say(
        "tutor",
        "Thank you. That's the end of this short preview lesson. Your report will be ready in a moment.",
        4200,
      );
      at(2500, () => {
        finish(sessionId);
        h.onStatus("ended");
      });
    }
    async setMuted() {}
    async disconnect() {
      this.timers.forEach(clearTimeout);
      this.timers = [];
    }
  }

  if (opts.me) current = opts.me(current);
  return { fetcher, ScriptedLesson, finish };
}
