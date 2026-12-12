import { unconfiguredAuth, type Report, type StartedSession } from "@ai-tutor/core";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { App } from "./App";
import { BLOCK_KEY } from "./screens/Welcome";
import { FakeAuth, FakeDevice, FakeLive, FakePush, FakeServer, me, renderApp, services } from "./testkit";

const home = (over = {}) => ({
  me: me(),
  last_report: null,
  streak_days: 3,
  due_reviews: 2,
  now: "2030-01-07T10:00:00Z",
  ...over,
});

const preview = {
  mode: "ielts_coach",
  minutes: 10,
  objectives: ["Past simple"],
  questions: 3,
  reviews: 1,
  target_structures: [],
  intro_line: "Let's practise past tenses.",
};

const started: StartedSession = {
  session: {
    id: "s1",
    mode: "ielts_coach",
    status: "created",
    end_reason: null,
    billable_s: 0,
    created_at: "2030-01-07T10:00:00Z",
    started_at: null,
    ended_at: null,
  },
  livekit: { url: "wss://lk.test", room: "room-s1", token: "join-token", expires_at: "2030-01-07T10:10:00Z" },
  plan: { minutes: 10, questions: 3, intro_line: null },
  remaining_s: 480,
};

const report: Report = {
  session_id: "s1",
  mode: "ielts_coach",
  speaking_seconds: 300,
  scored_seconds: 240,
  overall: { band: null, range: [6, 7], public: false, why_range_only: ["Not enough speech scored yet"] },
  criteria: { fc: { band: 6.5, range: [6, 7] }, gra: { band: 6, range: [5.5, 6.5] } },
  answers: [
    {
      turn_id: "t1",
      idx: 1,
      part: 1,
      question: "What did you do yesterday?",
      transcript: "Yesterday I goed to the market.",
      status: "done",
      bands: { fc: 6.5, gra: 6 },
      flags: [],
      corrections: [
        { quote: "I goed", fix: "I went", category: "verb tense", kind: "error", severity: "major" },
        { quote: "lorry", fix: "truck", category: "word choice", kind: "variety", severity: "minor" },
      ],
    },
  ],
  unscored_answers: 0,
  failed_answers: 0,
};

const signedInServer = () =>
  new FakeServer()
    .on("GET /v1/me", { body: me() })
    .on("GET /v1/home", { body: home() })
    .on("GET /v1/lessons/next", { body: preview });

describe("sign-in", () => {
  it("signs in with Google, the only way in", async () => {
    const auth = new FakeAuth(null);
    await renderApp({ server: signedInServer(), auth });
    const google = await screen.findByRole("button", { name: "Continue with Google" });
    expect(screen.queryByLabelText("Email")).toBeNull();
    await fireEvent.press(google);
    expect(auth.googleStarts).toBe(1);
    expect(await screen.findByText("Hello, Asha")).toBeOnTheScreen();
  });

  it("says when sign-in isn't set up in this build", async () => {
    const server = signedInServer();
    await render(
      <App auth={unconfiguredAuth} services={{ ...(await services(server)), live: () => new FakeLive() }} />,
    );
    expect(await screen.findByText(/Sign-in isn't set up in this build yet/)).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
    expect(server.calls).toHaveLength(0);
  });
});

describe("first run", () => {
  it("keeps a learner who fails the age check out on this phone for a day", async () => {
    const server = new FakeServer()
      .on("GET /v1/me", { body: me({ adult_confirmed: false }, { onboarding_done: false }) })
      .on("PATCH /v1/me/profile", {
        status: 403,
        body: { error: { code: "under_age", message: "Too young" } },
      });
    const device = new FakeDevice();
    await renderApp({ server, device, now: () => 1_000 });
    await screen.findByText(/Your tutor is an AI/);
    await fireEvent.changeText(screen.getByLabelText("What year were you born?"), "2015");
    await fireEvent(screen.getByLabelText(/I agree to the terms/), "valueChange", true);
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(device.flags.get(BLOCK_KEY)).toBe(String(1_000 + 24 * 3600_000)));
    expect(server.last("PATCH", "/v1/me/profile")?.body).toMatchObject({ birth_year: 2015 });
    expect(server.last("POST", "/v1/me/consents")).toBeUndefined();
  });

  it("records consents, then onboarding, then shows home", async () => {
    let current = me(
      { adult_confirmed: false, consents: { ...me().consents, terms: false } },
      { onboarding_done: false },
    );
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("GET /v1/home", { body: home() })
      .on("PATCH /v1/me/profile", (c) => {
        const b = c.body as Record<string, unknown>;
        current = b.onboarding_done
          ? me({}, { onboarding_done: true, goal: "interview" })
          : me({ consents: { ...me().consents, terms: false } }, { onboarding_done: false });
        return { body: current };
      })
      .on("POST /v1/me/consents", (c) => {
        const b = c.body as { kind: string; granted: boolean };
        if (b.kind === "terms") current = { ...current, consents: { ...current.consents, terms: b.granted } };
        return { status: 201, body: {} };
      });
    await renderApp({ server });
    await fireEvent.changeText(await screen.findByLabelText("What year were you born?"), "1995");
    await fireEvent(screen.getByLabelText(/I agree to the terms/), "valueChange", true);
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    await screen.findByLabelText("What should the tutor call you?");
    const consents = server.calls.filter((c) => c.path === "/v1/me/consents").map((c) => c.body);
    expect(consents).toEqual([
      { kind: "terms", granted: true, policy_version: "2026-12" },
      { kind: "audio_storage", granted: true, policy_version: "2026-12" },
    ]);
    await fireEvent.press(screen.getByRole("radio", { name: "Job interviews" }));
    await fireEvent.press(screen.getByRole("radio", { name: "15" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByText("Hello, Asha")).toBeOnTheScreen();
    expect(server.last("PATCH", "/v1/me/profile")?.body).toMatchObject({
      goal: "interview",
      daily_minutes: 15,
      onboarding_done: true,
      exam_date: null,
      target_band: null,
    });
  });
});

describe("practice and the live lesson", () => {
  it("offers placement first when the level isn't known", async () => {
    const server = signedInServer()
      .on("GET /v1/home", { body: home({ me: me({}, { cefr: null }) }) })
      .on("GET /v1/lessons/next", (c) => ({ body: { ...preview, mode: c.path.split("=")[1] } }));
    await renderApp({ server });
    await fireEvent.press(await screen.findByRole("button", { name: "Start the level check" }));
    await waitFor(() =>
      expect(server.last("GET", "/v1/lessons/next")?.path).toBe("/v1/lessons/next?mode=placement"),
    );
    expect(screen.queryByRole("radiogroup", { name: "Choose a lesson" })).toBeNull();
  });

  it("starts a lesson once per attempt and can take over a lesson open elsewhere", async () => {
    let tries = 0;
    const server = signedInServer().on("POST /v1/sessions", () =>
      ++tries === 1
        ? { status: 409, body: { error: { code: "session_active", message: "open" } } }
        : { status: 201, body: started },
    );
    const live = new FakeLive();
    await renderApp({ server, live });
    await fireEvent.press(await screen.findByRole("button", { name: "Start lesson" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Start" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Continue here instead" }));
    await screen.findByText("Listening");
    const posts = server.calls.filter((c) => c.method === "POST" && c.path === "/v1/sessions");
    expect(posts.map((c) => c.body)).toEqual([
      { mode: "ielts_coach", takeover: false, device: "android" },
      { mode: "ielts_coach", takeover: true, device: "android" },
    ]);
    expect(posts[0]!.headers.get("idempotency-key")).not.toBe(posts[1]!.headers.get("idempotency-key"));
    expect(live.connectedWith).toEqual({ url: "wss://lk.test", token: "join-token" });
  });

  it("explains when the minutes are used up", async () => {
    const server = signedInServer().on("POST /v1/sessions", {
      status: 402,
      body: { error: { code: "minutes_exhausted", message: "x" } },
    });
    await renderApp({ server });
    await fireEvent.press(await screen.findByRole("button", { name: "Start lesson" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText("You've used this period's speaking minutes.")).toBeOnTheScreen();
  });

  it("shows the cue card, timer and captions, mutes, and ends with the report", async () => {
    let clock = 10_000;
    const server = signedInServer()
      .on("POST /v1/sessions", { status: 201, body: started })
      .on("POST /v1/sessions/s1/end", { body: { ended: true } })
      .on("GET /v1/sessions/s1/report", { status: 202, body: { status: "pending", report: null } });
    const live = new FakeLive();
    await renderApp({ server, live, now: () => clock });
    await fireEvent.press(await screen.findByRole("button", { name: "Start lesson" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Start" }));
    await screen.findByText("Listening");
    await act(async () => {
      live.handlers!.onUi({
        state: "p2_prep",
        part: 2,
        cue: { text: "Describe a trip you enjoyed", points: ["where you went", "who with"] },
        timer: { name: "prep", ms: 60_000 },
        timer_ends_at: 70_000,
      });
      live.handlers!.onCaption({ who: "tutor", text: "Take a minute", final: false });
      live.handlers!.onCaption({ who: "tutor", text: "Take a minute to prepare.", final: true });
      live.handlers!.onTutorSpeaking(true);
    });
    expect(screen.getByText("Describe a trip you enjoyed")).toBeOnTheScreen();
    expect(screen.getByText(/Preparation time · 60 s/)).toBeOnTheScreen();
    expect(screen.getByText(/Take a minute to prepare\./)).toBeOnTheScreen();
    expect(screen.queryByText(/Take a minute$/)).toBeNull();
    expect(screen.getByText("Tutor is speaking")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Mute" }));
    expect(live.muted).toBe(true);
    clock = 70_000;
    await fireEvent.press(screen.getByRole("button", { name: "End lesson" }));
    expect(await screen.findByText(/being written/)).toBeOnTheScreen();
    expect(server.last("POST", "/v1/sessions/s1/end")).toBeDefined();
    expect(live.disconnected).toBeGreaterThan(0);
  });

  it("points to Settings when the microphone is refused", async () => {
    const server = signedInServer().on("POST /v1/sessions", { status: 201, body: started });
    const live = new FakeLive();
    live.connect = async () => {
      throw Object.assign(new Error("Microphone permission denied"), { name: "NotAllowedError" });
    };
    const device = new FakeDevice();
    await renderApp({ server, live, device });
    await fireEvent.press(await screen.findByRole("button", { name: "Start lesson" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Start" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Open settings" }));
    expect(device.settingsOpened).toBe(1);
  });
});

describe("report", () => {
  const openReport = async (server: FakeServer, device?: FakeDevice) => {
    const r = await renderApp({ server, ...(device ? { device } : {}) });
    await fireEvent.press(await screen.findByLabelText(/^History, tab/));
    await fireEvent.press(await screen.findByRole("button", { name: /Report \(Ready\)/ }));
    return r;
  };
  const historyServer = () =>
    signedInServer().on("GET /v1/sessions", {
      body: { items: [{ ...started.session, status: "ended", billable_s: 300, report_status: "ready" }] },
    });

  it("shows a range with the reason, only real mistakes, and takes feedback and disputes", async () => {
    const server = historyServer()
      .on("GET /v1/sessions/s1/report", { body: { status: "ready", report } })
      .on("POST /v1/turns/t1/corrections/0/feedback", { status: 201, body: {} })
      .on("POST /v1/disputes", { status: 201, body: {} })
      .on("PUT /v1/sessions/s1/rating", (c) => ({ body: { session_id: "s1", ...(c.body as object) } }));
    await openReport(server);
    expect(await screen.findByText("Likely band 6.0 to 7.0")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Why we show a range" }));
    expect(screen.getByText("• Not enough speech scored yet")).toBeOnTheScreen();
    expect(screen.getByText("I goed")).toBeOnTheScreen();
    expect(screen.queryByText("lorry")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Helpful" }));
    await screen.findByText("Thanks, noted.");
    expect(server.last("POST", "/v1/turns/t1/corrections/0/feedback")?.body).toEqual({ helpful: true });
    await fireEvent.press(screen.getByRole("button", { name: "Question this score" }));
    await fireEvent.press(screen.getByRole("radio", { name: "My accent was misheard" }));
    await fireEvent.changeText(screen.getByLabelText(/Anything to add/), "I said went");
    await fireEvent.press(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/A reviewer will look/);
    expect(server.last("POST", "/v1/disputes")?.body).toEqual({
      turn_id: "t1",
      reason: "misheard_accent",
      note: "I said went",
    });
    await fireEvent.press(screen.getByRole("button", { name: "Yes, it helped" }));
    await screen.findByText("Glad it helped. Thanks for telling us.");
    expect(server.last("PUT", "/v1/sessions/s1/rating")?.body).toEqual({ helpful: true });
    await fireEvent.press(screen.getByRole("button", { name: "Change answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Not really" }));
    await screen.findByText("Thanks for telling us. We'll use it to improve.");
    expect(server.last("PUT", "/v1/sessions/s1/rating")?.body).toEqual({ helpful: false });
  });

  it("opens a recording's link in the phone's player, or says to use the web app", async () => {
    let asLink = true;
    const server = historyServer()
      .on("GET /v1/sessions/s1/report", { body: { status: "ready", report } })
      .on("GET /v1/sessions/s1/turns/1/audio", () =>
        asLink ? { body: { url: "https://cdn.test/t1.webm" } } : { body: "x", type: "audio/webm" },
      );
    const device = new FakeDevice();
    await openReport(server, device);
    await fireEvent.press(await screen.findByRole("button", { name: "Play recording" }));
    await waitFor(() => expect(device.opened).toEqual(["https://cdn.test/t1.webm"]));
    asLink = false;
    await fireEvent.press(screen.getByRole("button", { name: "Play recording" }));
    expect(await screen.findByText("This recording can be played in the web app.")).toBeOnTheScreen();
  });

  it("checks again while the report is being written", async () => {
    jest.useFakeTimers();
    let ready = false;
    const server = historyServer().on("GET /v1/sessions/s1/report", () =>
      ready
        ? { body: { status: "ready", report } }
        : { status: 202, body: { status: "pending", report: null } },
    );
    await openReport(server);
    await screen.findByText(/being written/);
    ready = true;
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(await screen.findByText("Likely band 6.0 to 7.0")).toBeOnTheScreen();
    jest.useRealTimers();
  });
});

describe("progress", () => {
  it("draws one column per scored lesson with its band or range", async () => {
    const server = signedInServer().on("GET /v1/progress", {
      body: {
        points: [
          {
            session_id: "a",
            mode: "ielts_coach",
            at: "2030-01-02T10:00:00Z",
            overall: null,
            range: [5.5, 6.5],
            criteria: {},
            scored_seconds: 90,
          },
          {
            session_id: "b",
            mode: "ielts_mock",
            at: "2030-01-05T10:00:00Z",
            overall: 6.5,
            range: [6, 7],
            criteria: {},
            scored_seconds: 600,
          },
          {
            session_id: "c",
            mode: "everyday",
            at: "2030-01-06T10:00:00Z",
            overall: null,
            range: null,
            criteria: {},
            scored_seconds: 0,
          },
        ],
      },
    });
    await renderApp({ server });
    await fireEvent.press(await screen.findByLabelText(/^Progress, tab/));
    expect(await screen.findByLabelText(/: 5\.5–6\.5$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/: 6\.5$/)).toBeOnTheScreen();
    expect(screen.queryAllByLabelText(/^Jan 6, 2030/)).toHaveLength(0);
  });
});

describe("memory and account", () => {
  it("edits and deletes facts and changes learning settings", async () => {
    let facts = [
      {
        id: "f1",
        kind: "work",
        text: "Works as a nurse",
        quote: null,
        confidence: 0.9,
        created_at: "2030-01-01T00:00:00Z",
      },
    ];
    const view = () => ({
      facts,
      mistakes: [
        {
          key: "tense:irregular_past",
          description: "Irregular past tense",
          status: "practising",
          occurrences: 3,
          example: { said: "I goed", better: "I went" },
          last_seen_at: "2030-01-06T00:00:00Z",
          next_review_at: "2030-01-09T00:00:00Z",
        },
      ],
      skills: [{ skill: "past", label: "Past tenses", mastery: 0.4, observations: 5 }],
      settings: { strictness: 1, desired_retention: 0.9, remember_facts: true, level: "B2" },
      due_reviews: 1,
    });
    const server = signedInServer()
      .on("GET /v1/me/memory", () => ({ body: view() }))
      .on("PATCH /v1/me/memory/facts/f1", (c) => {
        facts = [{ ...facts[0]!, text: (c.body as { text: string }).text }];
        return { body: {} };
      })
      .on("DELETE /v1/me/memory/facts/f1", () => {
        facts = [];
        return { status: 204 };
      })
      .on("PATCH /v1/me/settings/learning", (c) => ({
        body: { strictness: 2, desired_retention: 0.9, remember_facts: true, ...(c.body as object) },
      }));
    await renderApp({ server });
    await fireEvent.press(await screen.findByRole("button", { name: "See what I remember" }));
    await screen.findByText("Works as a nurse");
    expect(screen.getByText("I goed")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Edit" }));
    await fireEvent.changeText(screen.getByLabelText("Edit"), "Works as a night nurse");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Works as a night nurse")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText(/Nothing yet/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("radio", { name: "As many as possible" }));
    await screen.findByText("Saved");
    expect(server.last("PATCH", "/v1/me/settings/learning")?.body).toEqual({ strictness: 2 });
  });

  it("sets a daily practice reminder and turns it off", async () => {
    let current = me();
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("GET /v1/home", { body: home() })
      .on("GET /v1/lessons/next", { body: preview })
      .on("PATCH /v1/me/profile", (c) => {
        current = { ...current, ...(c.body as object) };
        return { body: current };
      });
    await renderApp({ server });
    await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
    await fireEvent.press(await screen.findByRole("radio", { name: "6 PM" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.last("PATCH", "/v1/me/profile")?.body).toMatchObject({ reminder_hour: 18 }),
    );
    await screen.findByText("Saved");
    await fireEvent.press(screen.getByRole("radio", { name: "Off" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.last("PATCH", "/v1/me/profile")?.body).toMatchObject({ reminder_hour: null }),
    );
  });

  it("asks for notifications when a reminder is picked and sends the phone's token", async () => {
    let current = me();
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("GET /v1/home", { body: home() })
      .on("GET /v1/lessons/next", { body: preview })
      .on("POST /v1/me/push-tokens", { status: 204 })
      .on("PATCH /v1/me/profile", (c) => {
        current = { ...current, ...(c.body as object) };
        return { body: current };
      });
    const push = new FakePush("ask", true);
    await renderApp({ server, push });
    await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
    await fireEvent.press(await screen.findByRole("radio", { name: "8 AM" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
    expect(push.asked).toBe(1);
    expect(server.last("POST", "/v1/me/push-tokens")?.body).toEqual({
      token: "fcm-token-0001",
      platform: "android",
    });
    // A new token from Firebase reaches the server too.
    push.rotate("fcm-token-0002");
    await waitFor(() =>
      expect(server.last("POST", "/v1/me/push-tokens")?.body).toEqual({
        token: "fcm-token-0002",
        platform: "android",
      }),
    );
  });

  it("saves the reminder but says so when notifications are turned off", async () => {
    let current = me();
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("GET /v1/home", { body: home() })
      .on("GET /v1/lessons/next", { body: preview })
      .on("PATCH /v1/me/profile", (c) => {
        current = { ...current, ...(c.body as object) };
        return { body: current };
      });
    const device = new FakeDevice();
    await renderApp({ server, device, push: new FakePush("ask", false) });
    await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
    await fireEvent.press(await screen.findByRole("radio", { name: "8 AM" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
    expect(server.last("PATCH", "/v1/me/profile")?.body).toMatchObject({ reminder_hour: 8 });
    expect(server.last("POST", "/v1/me/push-tokens")).toBeUndefined();
    expect(screen.getByText(/Notifications are turned off/)).toBeOnTheScreen();
    await fireEvent.press(screen.getAllByRole("button", { name: "Open settings" })[0]!);
    expect(device.settingsOpened).toBe(1);
  });

  it("sends the token on launch when a reminder is set and notifications are allowed", async () => {
    const server = new FakeServer()
      .on("GET /v1/me", { body: { ...me(), reminder_hour: 19 } })
      .on("GET /v1/home", { body: home() })
      .on("GET /v1/lessons/next", { body: preview })
      .on("POST /v1/me/push-tokens", { status: 204 });
    const push = new FakePush(true);
    await renderApp({ server, push });
    await waitFor(() =>
      expect(server.last("POST", "/v1/me/push-tokens")?.body).toEqual({
        token: "fcm-token-0001",
        platform: "android",
      }),
    );
    expect(push.asked).toBe(0);
  });

  it("unlinks the phone when the learner signs out, so reminders stop reaching it", async () => {
    const server = new FakeServer()
      .on("GET /v1/me", { body: { ...me(), reminder_hour: 19 } })
      .on("GET /v1/home", { body: home() })
      .on("GET /v1/lessons/next", { body: preview })
      .on("POST /v1/me/push-tokens", { status: 204 })
      .on("DELETE /v1/me/push-tokens", { status: 204 });
    const auth = new FakeAuth();
    await renderApp({ server, auth, push: new FakePush(true) });
    await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
    await fireEvent.press(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(auth.current).toBeNull());
    expect(server.last("DELETE", "/v1/me/push-tokens")?.body).toEqual({ token: "fcm-token-0001" });
  });

  it("unlinks the phone on launch when this account has no reminder", async () => {
    // Someone else may have used this phone with reminders on; their reminders must not land here.
    const server = new FakeServer()
      .on("GET /v1/me", { body: { ...me(), reminder_hour: null } })
      .on("GET /v1/home", { body: home() })
      .on("GET /v1/lessons/next", { body: preview })
      .on("DELETE /v1/me/push-tokens", { status: 204 });
    await renderApp({ server, push: new FakePush(true) });
    await waitFor(() =>
      expect(server.last("DELETE", "/v1/me/push-tokens")?.body).toEqual({ token: "fcm-token-0001" }),
    );
    expect(server.last("POST", "/v1/me/push-tokens")).toBeUndefined();
  });

  it("shares the data export and deletes the account only after typing DELETE", async () => {
    let polls = 0;
    const server = signedInServer()
      .on("POST /v1/me/export", { status: 202, body: { job_id: "j1" } })
      .on("GET /v1/me/exports/j1", () =>
        ++polls < 2 ? { status: 202, body: {} } : { body: { learner: "Asha" } },
      )
      .on("DELETE /v1/me", { status: 202, body: {} });
    const device = new FakeDevice();
    const auth = new FakeAuth();
    jest.useFakeTimers();
    await renderApp({ server, device, auth });
    await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
    await fireEvent.press(await screen.findByRole("button", { name: "Download my data" }));
    await screen.findByText("Preparing your file…");
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    await fireEvent.press(await screen.findByRole("button", { name: "Share my data file" }));
    expect(device.shared).toEqual([{ title: "my-data.json", text: '{"learner":"Asha"}' }]);
    jest.useRealTimers();
    const del = screen.getByRole("button", { name: "Delete my account" });
    expect(del).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText(/Type DELETE/), "DELETE");
    await fireEvent.press(screen.getByRole("button", { name: "Delete my account" }));
    await waitFor(() => expect(server.last("DELETE", "/v1/me")?.body).toEqual({ confirm: "DELETE" }));
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeOnTheScreen();
  });
});
