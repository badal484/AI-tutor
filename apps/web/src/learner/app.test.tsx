// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCK_KEY } from "./pages/Welcome.js";
import { BandChart } from "./pages/Progress.js";
import { FakeAuth, FakeLive, FakeServer, me, renderApp } from "./testkit.js";
import type { Report, StartedSession } from "@ai-tutor/core";
import { render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { i18n } from "./i18n.js";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const home = (over = {}) => ({
  me: me(),
  last_report: null,
  streak_days: 3,
  due_reviews: 2,
  now: "2030-01-07T10:00:00Z",
  ...over,
});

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
  plan: { minutes: 10, questions: 3, intro_line: "Let's practise past tenses." },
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

describe("sign-in", () => {
  it("signs in with Google, the only way in", async () => {
    const server = new FakeServer().on("GET /v1/me", { body: me() }).on("GET /v1/home", { body: home() });
    const auth = new FakeAuth(null);
    renderApp("/", { server, auth });
    const google = await screen.findByRole("button", { name: "Continue with Google" });
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(google);
    expect(auth.googleStarts).toBe(1);
    expect(await screen.findByText("Hello, Asha")).toBeTruthy();
  });

  it("makes the button usable again when the browser comes back from Google's page", async () => {
    const server = new FakeServer().on("GET /v1/me", { body: me() }).on("GET /v1/home", { body: home() });
    const auth = new FakeAuth(null);
    // The real sign-in leaves for Google's page, so its promise never settles here.
    auth.google = () => {
      auth.googleStarts++;
      return new Promise<void>(() => {});
    };
    renderApp("/", { server, auth });
    const google = await screen.findByRole("button", { name: "Continue with Google" });
    await userEvent.click(google);
    expect((google as HTMLButtonElement).disabled).toBe(true);
    const back = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(back, "persisted", { value: true });
    act(() => void window.dispatchEvent(back));
    expect((google as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("first visit", () => {
  it("asks for the birth year and terms, then the goals, then shows home", async () => {
    let current = me(
      {
        adult_confirmed: false,
        consents: { terms: false, audio_storage: false, model_improvement: false, marketing: false },
      },
      { onboarding_done: false },
    );
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("PATCH /v1/me/profile", (c) => {
        const b = c.body as Record<string, unknown>;
        if (b.birth_year) current = { ...current, adult_confirmed: true };
        if (b.onboarding_done)
          current = { ...current, profile: { ...current.profile, onboarding_done: true, goal: "interview" } };
        return { body: current };
      })
      .on("POST /v1/me/consents", (c) => {
        const b = c.body as { kind: "terms"; granted: boolean };
        current = { ...current, consents: { ...current.consents, [b.kind]: b.granted } };
        return { status: 201, body: {} };
      })
      .on("GET /v1/home", () => ({ body: home({ me: current }) }));
    renderApp("/", { server });

    expect(await screen.findByText(/Your tutor is an AI/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("What year were you born?"), "1995");
    await userEvent.click(screen.getByLabelText(/I agree to the terms/));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Tell us about your goals")).toBeTruthy();
    const consents = server.calls.filter((c) => c.path === "/v1/me/consents").map((c) => c.body);
    expect(consents).toContainEqual({ kind: "terms", granted: true, policy_version: "2026-12" });
    expect(consents).toContainEqual({ kind: "audio_storage", granted: false, policy_version: "2026-12" });
    expect(server.last("PATCH", "/v1/me/profile")!.body).toMatchObject({ birth_year: 1995 });

    await userEvent.click(screen.getByLabelText("Job interviews"));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByText("Hello, Asha")).toBeTruthy();
    expect(server.last("PATCH", "/v1/me/profile")!.body).toMatchObject({
      goal: "interview",
      onboarding_done: true,
      exam_date: null,
      target_variety: "international",
      daily_minutes: 10,
    });
  });

  it("blocks under-18s and keeps only a short-lived flag on this device", async () => {
    const server = new FakeServer()
      .on("GET /v1/me", {
        body: me({
          adult_confirmed: false,
          consents: { terms: false, audio_storage: false, model_improvement: false, marketing: false },
        }),
      })
      .on("PATCH /v1/me/profile", { status: 403, body: { error: { code: "under_age", message: "no" } } });
    renderApp("/", { server });
    await userEvent.type(await screen.findByLabelText("What year were you born?"), "2012");
    await userEvent.click(screen.getByLabelText(/I agree to the terms/));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/You need to be 18 or over/)).toBeTruthy();
    expect(Number(localStorage.getItem(BLOCK_KEY))).toBeGreaterThan(Date.now());
    expect(server.calls.some((c) => c.path === "/v1/me/consents")).toBe(false);
  });
});

describe("home", () => {
  it("shows minutes, streak and due reviews, and offers the level check before a level exists", async () => {
    const server = new FakeServer()
      .on("GET /v1/me", { body: me() })
      .on("GET /v1/home", { body: home({ me: me({}, { cefr: null }) }) });
    renderApp("/", { server });
    expect(await screen.findByText("8 speaking minutes left this period")).toBeTruthy();
    expect(screen.getByText("3 day streak")).toBeTruthy();
    expect(screen.getByText("2 mistakes to review today")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start the level check" }).getAttribute("href")).toBe(
      "/practice?mode=placement",
    );
  });
});

describe("a live lesson", () => {
  function lessonServer() {
    return new FakeServer()
      .on("GET /v1/me", { body: me() })
      .on("GET /v1/lessons/next", {
        body: {
          mode: "ielts_coach",
          minutes: 10,
          objectives: ["Use past tenses"],
          questions: 3,
          reviews: 1,
          target_structures: [],
          intro_line: "Let's practise past tenses.",
        },
      })
      .on("POST /v1/sessions", { status: 201, body: started })
      .on("POST /v1/sessions/s1/end", { body: { ended: true } })
      .on("GET /v1/sessions/s1/report", { status: 202, body: { status: "pending", report: null } });
  }

  it("previews the plan, joins with the token, shows the cue card, timer and captions, and ends", async () => {
    const server = lessonServer();
    const live = new FakeLive();
    let t = 1_000_000;
    renderApp("/practice?mode=ielts_coach", { server, live, now: () => t });
    expect(await screen.findByText("Let's practise past tenses.")).toBeTruthy();
    expect(screen.getByText("Includes 1 review of an earlier mistake")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));

    const post = server.last("POST", "/v1/sessions")!;
    expect(post.body).toEqual({ mode: "ielts_coach", takeover: false, device: "web" });
    expect(post.headers.get("idempotency-key")).toMatch(/[0-9a-f-]{36}/);
    expect(post.headers.get("authorization")).toBe("Bearer tok");

    expect(await screen.findByText(/You're talking with an AI tutor/)).toBeTruthy();
    expect(live.connectedWith).toEqual({ url: "wss://lk.test", token: "join-token" });
    act(() => {
      live.handlers!.onUi({
        state: "p2_prep",
        part: 2,
        cue: { text: "Describe a journey you remember.", points: ["where you went", "who you went with"] },
        timer: { name: "p2_prep_done", ms: 60_000 },
        timer_ends_at: t + 60_000,
      });
      live.handlers!.onCaption({ who: "tutor", text: "Take a moment", final: false });
      live.handlers!.onCaption({ who: "tutor", text: "Take a moment to think.", final: true });
      live.handlers!.onCaption({ who: "you", text: "Okay", final: true });
    });
    expect(screen.getByText("Describe a journey you remember.")).toBeTruthy();
    expect(screen.getByText("who you went with")).toBeTruthy();
    expect(screen.getByRole("timer").textContent).toContain("Preparation time · 60 s");
    expect(
      screen.getAllByRole("listitem").filter((li) => li.textContent?.includes("Take a moment")),
    ).toHaveLength(1);
    expect(screen.getByText(/Take a moment to think\./)).toBeTruthy();

    t += 15_000;
    await waitFor(() => expect(screen.getByRole("timer").textContent).toContain("45 s"));

    await userEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(live.muted).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "End lesson" }));
    expect(server.last("POST", "/v1/sessions/s1/end")).toBeTruthy();
    expect(await screen.findByText(/Your report is being written/)).toBeTruthy();
    expect(live.disconnected).toBeGreaterThan(0);
  });

  it("offers to continue here when a lesson is open elsewhere", async () => {
    let n = 0;
    const server = lessonServer().on("POST /v1/sessions", () =>
      ++n === 1
        ? { status: 409, body: { error: { code: "session_active", message: "open" } } }
        : { status: 201, body: started },
    );
    renderApp("/practice?mode=ielts_coach", { server });
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue here instead" }));
    expect(server.last("POST", "/v1/sessions")!.body).toMatchObject({ takeover: true });
    expect(await screen.findByText(/You're talking with an AI tutor/)).toBeTruthy();
  });

  it("says when the minutes have run out", async () => {
    const server = lessonServer().on("POST /v1/sessions", {
      status: 402,
      body: { error: { code: "minutes_exhausted", message: "used" } },
    });
    renderApp("/practice?mode=ielts_coach", { server });
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText("You've used this period's speaking minutes.")).toBeTruthy();
  });

  it("can't rejoin from a bare link, because the join token isn't kept", async () => {
    renderApp("/live/s1", { server: lessonServer() });
    expect(await screen.findByText(/This lesson isn't open on this page/)).toBeTruthy();
  });
});

describe("the report", () => {
  it("waits while it is written, then shows the range, the corrections and takes feedback", async () => {
    let ready = false;
    const server = new FakeServer()
      .on("GET /v1/me", { body: me() })
      .on("GET /v1/sessions/s1/report", () =>
        ready
          ? { body: { status: "ready", report_version: 1, report } }
          : { status: 202, body: { status: "pending", report: null } },
      )
      .on("POST /v1/turns/t1/corrections/0/feedback", { body: { ok: true } })
      .on("POST /v1/disputes", { status: 201, body: { id: "d1" } })
      .on("PUT /v1/sessions/s1/rating", (c) => ({ body: { session_id: "s1", ...(c.body as object) } }))
      .on("GET /v1/sessions/s1/turns/1/audio", { body: { url: "https://files.test/a.webm" } });
    renderApp("/sessions/s1", { server });
    expect(await screen.findByText(/Your report is being written/)).toBeTruthy();
    ready = true;
    expect(await screen.findByText("Likely band 6.0 to 7.0", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText("Not enough speech scored yet")).toBeTruthy();
    expect(screen.getByText("Better: I went")).toBeTruthy();
    // Variety differences are never shown as corrections.
    expect(screen.queryByText("Better: truck")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Helpful" }));
    expect(server.last("POST", "/v1/turns/t1/corrections/0/feedback")!.body).toEqual({ helpful: true });
    expect(await screen.findByText("Thanks, noted.")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Play recording" }));
    await waitFor(() =>
      expect(document.querySelector("audio")?.getAttribute("src")).toBe("https://files.test/a.webm"),
    );

    await userEvent.click(screen.getByRole("button", { name: "Question this score" }));
    await userEvent.selectOptions(screen.getByLabelText("What seems wrong?"), "misheard_accent");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(server.last("POST", "/v1/disputes")!.body).toEqual({ turn_id: "t1", reason: "misheard_accent" });
    expect(await screen.findByText("Sent. A reviewer will look at it.")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Not really" }));
    expect(server.last("PUT", "/v1/sessions/s1/rating")!.body).toEqual({ helpful: false });
    expect(await screen.findByText("Thanks for telling us. We'll use it to improve.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Change answer" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, it helped" }));
    expect(server.last("PUT", "/v1/sessions/s1/rating")!.body).toEqual({ helpful: true });
    expect(await screen.findByText("Glad it helped. Thanks for telling us.")).toBeTruthy();
  }, 10_000);
});

describe("what the tutor remembers", () => {
  it("edits and deletes facts and changes learning settings", async () => {
    const view = {
      facts: [
        {
          id: "f1",
          kind: "interest",
          text: "Plays cricket",
          quote: "I play cricket",
          confidence: 0.9,
          created_at: "2030-01-01T00:00:00Z",
        },
      ],
      mistakes: [
        {
          key: "tense:irregular_past",
          description: "Regular ending on an irregular verb",
          status: "practising",
          occurrences: 2,
          example: { said: "I goed", better: "I went" },
          last_seen_at: "2030-01-06T00:00:00Z",
          next_review_at: "2030-01-08T00:00:00Z",
        },
      ],
      skills: [{ skill: "past_narrative", label: "Talking about the past", mastery: 0.42, observations: 5 }],
      settings: { level: "B1", strictness: 1, desired_retention: 0.85, remember_facts: true },
      due_reviews: 1,
    };
    const server = new FakeServer()
      .on("GET /v1/me", { body: me() })
      .on("GET /v1/me/memory", { body: view })
      .on("PATCH /v1/me/memory/facts/f1", { body: { id: "f1", text: "Plays cricket on Sundays" } })
      .on("DELETE /v1/me/memory/facts/f1", { body: { deleted: true } })
      .on("PATCH /v1/me/settings/learning", (c) => ({ body: { ...view.settings, ...(c.body as object) } }));
    renderApp("/memory", { server });
    expect(await screen.findByText("Regular ending on an irregular verb")).toBeTruthy();
    expect(screen.getByText("Level: B1")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const input = screen.getByLabelText("Edit");
    await userEvent.clear(input);
    await userEvent.type(input, "Plays cricket on Sundays");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(server.last("PATCH", "/v1/me/memory/facts/f1")!.body).toEqual({
      text: "Plays cricket on Sundays",
    });

    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(server.last("DELETE", "/v1/me/memory/facts/f1")).toBeTruthy();

    await userEvent.selectOptions(screen.getByLabelText("How often should the tutor correct you?"), "2");
    expect(server.last("PATCH", "/v1/me/settings/learning")!.body).toEqual({ strictness: 2 });
    fireEvent.click(screen.getByLabelText("Remember things I tell the tutor about myself"));
    await waitFor(() =>
      expect(server.last("PATCH", "/v1/me/settings/learning")!.body).toEqual({ remember_facts: false }),
    );
  });
});

describe("progress chart", () => {
  it("draws one point per scored lesson", () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <BandChart
          points={[
            {
              session_id: "a",
              mode: "ielts_coach",
              at: "2030-01-01T00:00:00Z",
              overall: null,
              range: [5.5, 6.5],
              criteria: {},
              scored_seconds: 120,
            },
            {
              session_id: "b",
              mode: "ielts_coach",
              at: "2030-01-03T00:00:00Z",
              overall: 6.5,
              range: [6, 7],
              criteria: {},
              scored_seconds: 200,
            },
            {
              session_id: "c",
              mode: "everyday",
              at: "2030-01-04T00:00:00Z",
              overall: null,
              range: null,
              criteria: {},
              scored_seconds: 0,
            },
          ]}
        />
      </I18nextProvider>,
    );
    expect(container.querySelectorAll("circle")).toHaveLength(2);
    expect(container.querySelector("path.range")).toBeTruthy();
  });
});

describe("account", () => {
  it("sets a daily practice reminder and turns it off", async () => {
    let current = me();
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("PATCH /v1/me/profile", (c) => {
        current = { ...current, ...(c.body as object) };
        return { body: current };
      });
    renderApp("/account", { server, auth: new FakeAuth() });
    const select = (await screen.findByLabelText(/Daily reminder/)) as HTMLSelectElement;
    expect(select.value).toBe("-1");
    await userEvent.selectOptions(select, "18");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.last("PATCH", "/v1/me/profile")!.body).toMatchObject({ reminder_hour: 18 }),
    );
    await userEvent.selectOptions(select, "-1");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.last("PATCH", "/v1/me/profile")!.body).toMatchObject({ reminder_hour: null }),
    );
  });

  it("changes a consent and asks before deleting", async () => {
    let current = me();
    const server = new FakeServer()
      .on("GET /v1/me", () => ({ body: current }))
      .on("POST /v1/me/consents", (c) => {
        const b = c.body as { kind: "marketing"; granted: boolean };
        current = { ...current, consents: { ...current.consents, [b.kind]: b.granted } };
        return { status: 201, body: {} };
      })
      .on("DELETE /v1/me", { status: 202, body: { job_id: "u1" } });
    const auth = new FakeAuth();
    renderApp("/account", { server, auth });
    fireEvent.click(await screen.findByLabelText("Send me tips and offers by email"));
    await waitFor(() =>
      expect(server.last("POST", "/v1/me/consents")!.body).toEqual({
        kind: "marketing",
        granted: true,
        policy_version: "2026-12",
      }),
    );
    const del = screen.getByRole("button", { name: "Delete my account" }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(/Type DELETE/), "DELETE");
    await userEvent.click(del);
    expect(server.last("DELETE", "/v1/me")!.body).toEqual({ confirm: "DELETE" });
    await waitFor(() => expect(auth.current).toBeNull());
  });
});
