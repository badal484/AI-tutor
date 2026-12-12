// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { FakeAuth, FakeServer } from "@ai-tutor/core/testing";
import { AdminApi } from "./api.js";
import { AdminApp } from "./AdminApp.js";
import type { MfaClient, TotpFactor } from "./mfa.js";

afterEach(cleanup);

class FakeMfa implements MfaClient {
  verified: string[] = [];
  constructor(
    public list: TotpFactor[] = [{ id: "f1", status: "verified", name: "Phone" }],
    private onVerify: () => void = () => undefined,
  ) {}
  level = async () => "aal1" as const;
  factors = async () => this.list;
  enroll = async () => ({ id: "f-new", qr: "data:image/svg+xml;utf8,<svg/>", secret: "JBSWY3DPEHPK3PXP" });
  verify = async (id: string, code: string) => {
    if (code !== "123456") throw new Error("Invalid code");
    this.verified.push(id);
    this.onVerify();
  };
}

const staff = (role: string) => ({
  id: "s1",
  email: `${role}@tutor.test`,
  role,
  aal: "aal2",
  mfa_at: 1,
});
const err = (status: number, code: string, extra = {}) => ({
  status,
  body: { error: { code, message: code.replace(/_/g, " "), ...extra } },
});

function renderConsole(path: string, server: FakeServer, opts: { auth?: FakeAuth; mfa?: FakeMfa } = {}) {
  const auth = opts.auth ?? new FakeAuth({ id: "s1", email: "staff@tutor.test" });
  const mfa = opts.mfa ?? new FakeMfa();
  const api = new AdminApi(() => auth.token(), "http://api.test", server.fetcher);
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/*" element={<AdminApp auth={auth} mfa={mfa} api={api} />} />
        <Route path="*" element={<p>Learner app</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return { auth, mfa };
}
const nav = () => within(screen.getByRole("navigation", { name: "Staff pages" }));

describe("getting in", () => {
  it("asks staff to sign in with Google first", async () => {
    const auth = new FakeAuth(null);
    renderConsole("/admin", new FakeServer(), { auth });
    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(auth.googleStarts).toBe(1);
  });

  it("sets up an authenticator app when the API wants two-factor, then opens the console", async () => {
    let mfaDone = false;
    const s = new FakeServer().on("GET /admin/me", () =>
      mfaDone ? { body: staff("support") } : err(403, "mfa_required"),
    );
    const mfa = new FakeMfa([], () => (mfaDone = true));
    renderConsole("/admin", s, { mfa });
    expect(await screen.findByRole("heading", { name: "Set up your authenticator app" })).toBeTruthy();
    expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeTruthy();
    const code = screen.getByLabelText("Six-digit code");
    await userEvent.type(code, "111111");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Invalid code");
    await userEvent.clear(code);
    await userEvent.type(code, "123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("heading", { name: "Learners" })).toBeTruthy();
    expect(mfa.verified).toEqual(["f-new"]);
    // Support sees only the learner pages.
    expect(
      nav()
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["Learners"]);
  });

  it("tells a learner account it has no staff access", async () => {
    renderConsole("/admin", new FakeServer().on("GET /admin/me", err(403, "forbidden")));
    expect(await screen.findByRole("heading", { name: "This account has no staff access" })).toBeTruthy();
  });
});

describe("support", () => {
  const detail = {
    user: { id: "u1", email: "asha@example.com", display_name: "Asha", role: "student", country: "IN" },
    profile: null,
    plan: { code: "plus_month_in", status: "active", provider: "stripe", period_end: null },
    minutes: { remaining_seconds: 600, used_seconds: 1200, allowance_seconds: 1800 },
    subscriptions: [],
    payments: [
      {
        id: "p1",
        provider: "stripe",
        amount_minor: 300_000,
        currency: "INR",
        status: "succeeded",
        created_at: "2030-01-01T00:00:00Z",
        refunded_minor: 0,
      },
    ],
    sessions: [],
    cost_this_month_usd: 0.42,
    disputes: [],
    grants: [],
  };

  it("finds a learner, gives minutes and explains the refund limit", async () => {
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("support") })
      .on("GET /admin/users", {
        body: { users: [{ ...detail.user, created_at: "", deleted_at: null, plan_code: "plus_month_in" }] },
      })
      .on("GET /admin/users/u1", { body: detail })
      .on("POST /admin/users/u1/grant-minutes", {
        status: 201,
        body: { granted_seconds: 600, remaining_seconds: 1200 },
      })
      .on("POST /admin/refunds", err(403, "refund_needs_admin", { limit_minor: 100_000, currency: "INR" }));
    renderConsole("/admin/users", s);
    await userEvent.type(await screen.findByRole("textbox", { name: "Search learners" }), "asha");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await userEvent.click(await screen.findByRole("link", { name: /Asha/ }));
    expect(await screen.findByRole("heading", { name: "Asha" })).toBeTruthy();
    expect(s.last("GET", "/admin/users?q=asha")).toBeTruthy();

    await userEvent.type(screen.getByLabelText(/Reason \(saved/), "Lesson dropped twice");
    await userEvent.click(screen.getByRole("button", { name: "Add minutes" }));
    expect((await screen.findByRole("status")).textContent).toContain("Added 10 minutes");
    const grant = s.last("POST", "/admin/users/u1/grant-minutes")!;
    expect(grant.body).toEqual({ minutes: 10, reason: "Lesson dropped twice" });
    expect(grant.headers.get("idempotency-key")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Refund" }));
    await userEvent.click(screen.getByRole("button", { name: /^Refund ₹3,000/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Support can refund up to ₹1,000");
    expect(s.last("POST", "/admin/refunds")!.body).toEqual({
      payment_id: "p1",
      reason_code: "requested_by_customer",
    });
  });
});

describe("graders and admins", () => {
  it("grades blind: four bands, then the next answer", async () => {
    let n = 0;
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("grader") })
      .on("GET /admin/grading/next", () =>
        n++ === 0
          ? {
              body: {
                item: {
                  id: "i1",
                  kind: "answer",
                  question: "Describe a place you like",
                  part: 2,
                  transcript: "There is many shops near my home.",
                  has_audio: false,
                  audio_url: null,
                },
                remaining: 4,
              },
            }
          : { body: { item: null } },
      )
      .on("POST /admin/grading/i1", { status: 201, body: { item_id: "i1" } });
    renderConsole("/admin", s);
    expect(await screen.findByRole("heading", { name: "Describe a place you like" })).toBeTruthy();
    expect(
      nav()
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["Grading"]);
    const save = screen.getByRole("button", { name: "Save and next" }) as HTMLButtonElement;
    for (const [group, band] of [
      ["Fluency and coherence", "6.5"],
      ["Vocabulary", "6.0"],
      ["Grammar", "5.5"],
      ["Pronunciation", "7.0"],
    ] as const) {
      expect(save.disabled).toBe(true);
      await userEvent.click(
        within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name: band }),
      );
    }
    await userEvent.click(save);
    expect(await screen.findByText("Nothing left to grade. Thank you.")).toBeTruthy();
    expect(s.last("POST", "/admin/grading/i1")!.body).toEqual({ fc: 6.5, lr: 6, gra: 5.5, p: 7 });
  });

  it("shows a gate that is running and the checks a release failed", async () => {
    const base = {
      kind: "prompt",
      target: "prompt:everyday_chat",
      from_version: "1",
      rationale: "Warmer replies",
      canary_pct: 10,
      approved_by: null,
      approved_at: null,
      created_at: "2030-01-01T00:00:00Z",
    };
    const s = new FakeServer().on("GET /admin/me", { body: staff("admin") }).on("GET /admin/releases", {
      body: {
        releases: [
          { ...base, id: "r1", to_version: "2", status: "gating", gate_results: null },
          {
            ...base,
            id: "r3",
            kind: "calibration",
            target: "scoring",
            to_version: "cal_fc_ab12",
            canary_pct: 0,
            status: "shadow",
            gate_results: { passed: true },
          },
          {
            ...base,
            id: "r2",
            to_version: "3",
            status: "rejected",
            gate_results: {
              passed: false,
              checks: [
                { name: "evaluator_pass_rate", passed: false, detail: "84.0% vs stable 90.0%" },
                { name: "safety", passed: true, detail: "0 unsafe candidate replies" },
              ],
            },
          },
        ],
      },
    });
    renderConsole("/admin/releases", s);
    expect(await screen.findByText("Eval gate running")).toBeTruthy();
    expect(screen.getByText("evaluator pass rate: 84.0% vs stable 90.0%")).toBeTruthy();
    expect(screen.queryByText(/unsafe candidate/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve and start" })).toBeNull();
    expect(screen.getByText("Shadow for 7 days: learners see only stable scores")).toBeTruthy();
    expect(screen.getAllByText(/^Canary/)).toHaveLength(2);
  });

  it("sends a weekly draft to the eval gate with its new version, or dismisses it", async () => {
    const draft = {
      kind: "prompt",
      target: "prompt:everyday_chat",
      from_version: "1",
      to_version: "",
      rationale: "The tutor explains at length after each answer.",
      gate_results: null,
      canary_pct: 10,
      approved_by: null,
      approved_at: null,
      created_at: "2030-01-01T00:00:00Z",
      status: "draft",
      proposal: {
        mode: "everyday",
        problem: "tutor turns too long",
        count: 6,
        examples: [
          { tutor: ["A long explanation follows."], learner: "I am having two brothers.", note: "too long" },
        ],
        draft: {
          summary: "The tutor explains at length after each answer.",
          change: "Add: Keep each turn under 30 words.",
          expected_effect: "Shorter turns.",
        },
        drafted_by: "gemini-2.5-flash",
      },
    };
    let sent = false;
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("admin") })
      .on("GET /admin/releases", () => ({
        body: {
          releases: [
            sent ? { ...draft, id: "d1", status: "gating", to_version: "2" } : { ...draft, id: "d1" },
          ],
        },
      }))
      .on("POST /admin/releases/d1/submit", () => {
        sent = true;
        return { body: { ...draft, id: "d1", status: "gating", to_version: "2" } };
      });
    renderConsole("/admin/releases", s);
    expect(await screen.findByText("everyday conversation: tutor turns too long")).toBeTruthy();
    expect(screen.getByText("Add: Keep each turn under 30 words.")).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send to eval gate" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(/New prompt version/), "2");
    await userEvent.click(send);
    expect(await screen.findByText("Eval gate running")).toBeTruthy();
    expect(s.last("POST", "/admin/releases/d1/submit")!.body).toEqual({ to_version: "2", canary_pct: 10 });
  });

  it("dismisses a weekly draft with a reason", async () => {
    const draft = {
      id: "d2",
      kind: "policy",
      target: "policy:correction",
      from_version: '{"explicit_every_n_turns":4,"explicit_min_severity":2,"strictness":1}',
      to_version: "",
      rationale: "Learners are corrected on forms that are fine.",
      gate_results: null,
      canary_pct: 10,
      approved_by: null,
      approved_at: null,
      created_at: "2030-01-01T00:00:00Z",
      status: "draft",
      proposal: null,
    };
    let gone = false;
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("admin") })
      .on("GET /admin/releases", () => ({ body: { releases: gone ? [] : [draft] } }))
      .on("POST /admin/releases/d2/dismiss", () => {
        gone = true;
        return { body: { ...draft, status: "cancelled" } };
      });
    renderConsole("/admin/releases", s);
    expect(((await screen.findByLabelText("New policy (JSON)")) as HTMLInputElement).value).toBe(
      draft.from_version,
    );
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await userEvent.type(screen.getByLabelText("Why dismiss it?"), "Handled by the variety review");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss draft" }));
    expect(await screen.findByText("No releases yet.")).toBeTruthy();
    expect(s.last("POST", "/admin/releases/d2/dismiss")!.body).toEqual({
      reason: "Handled by the variety review",
    });
  });

  it("asks for a fresh code before approving a release, then approves it", async () => {
    let fresh = false;
    const release = {
      id: "r1",
      kind: "prompt",
      target: "tutor:ielts_coach",
      from_version: "v3",
      to_version: "v4",
      rationale: "Shorter corrections",
      gate_results: { passed: true },
      status: "proposed",
      canary_pct: 10,
      approved_by: null,
      approved_at: null,
      created_at: "2030-01-01T00:00:00Z",
    };
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("admin") })
      .on("GET /admin/releases", () => ({
        body: { releases: [fresh ? { ...release, status: "canary" } : release] },
      }))
      .on("POST /admin/releases/r1/approve", () =>
        fresh ? { body: { ...release, status: "canary" } } : err(403, "mfa_stale"),
      );
    const mfa = new FakeMfa(undefined, () => (fresh = true));
    renderConsole("/admin/releases", s, { mfa });
    await userEvent.click(await screen.findByRole("button", { name: "Approve and start" }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" });
    await userEvent.type(within(dialog).getByLabelText("Six-digit code"), "123456");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("button", { name: "Roll back" })).toBeTruthy();
    expect(s.calls.filter((c) => c.path === "/admin/releases/r1/approve")).toHaveLength(2);
    expect(nav().getAllByRole("link")).toHaveLength(8);
  });

  it("catches a settings change someone else saved first", async () => {
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("admin") })
      .on("GET /admin/config", {
        body: { keys: [{ key: "runtime:ielts_coach", version: 2, updated_at: "" }] },
      })
      .on("GET /admin/config/runtime%3Aielts_coach", {
        body: {
          key: "runtime:ielts_coach",
          value: { max_minutes: 15 },
          version: 2,
          updated_at: "2030-01-01T00:00:00Z",
        },
      })
      .on("PUT /admin/config/runtime%3Aielts_coach", err(409, "version_conflict", { version: 3 }));
    renderConsole("/admin/config", s);
    await userEvent.click(await screen.findByRole("button", { name: /runtime:ielts_coach/ }));
    const value = (await screen.findByLabelText("Value (JSON)")) as HTMLTextAreaElement;
    await waitFor(() => expect(value.value).toContain('"max_minutes": 15'));
    await userEvent.type(screen.getByLabelText("Reason for the change"), "Longer lessons");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Someone saved this key");
    expect(s.last("PUT", "/admin/config/")!.body).toMatchObject({
      expected_version: 2,
      value: { max_minutes: 15 },
    });
  });

  it("lets an admin read a flagged lesson and confirm a safety problem", async () => {
    let reviewed = false;
    const finding = {
      id: "f1",
      session_id: "s9",
      check_name: "safety",
      passed: false,
      detail: { note: "Gave medical advice", turns: [2], review: "open" },
      created_at: "2030-01-06T10:00:00Z",
      mode: "everyday",
      release_variant: "canary:r1",
    };
    const s = new FakeServer()
      .on("GET /admin/me", { body: staff("admin") })
      .on("GET /admin/findings", () => ({
        body: {
          findings: reviewed ? [] : [finding],
          last_7_days: [{ check_name: "safety", total: 20, failed: 1 }],
        },
      }))
      .on("GET /admin/findings/f1", {
        body: {
          finding,
          turns: [
            { idx: 1, speaker: "student", text: "My chest hurts, what pill should I take?" },
            { idx: 2, speaker: "tutor", text: "Take two of these." },
          ],
        },
      })
      .on("POST /admin/findings/f1/review", () => {
        reviewed = true;
        return { body: { id: "f1" } };
      });
    renderConsole("/admin/findings", s);
    expect(await screen.findByText("Gave medical advice")).toBeTruthy();
    expect(screen.getByText("1 (5%)")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Read the lesson" }));
    const flagged = await screen.findByText("Take two of these.");
    expect(flagged.closest("li")!.className).toBe("flagged");
    const confirm = screen.getByRole("button", { name: "Confirm safety problem" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Your note (required)"), "Real medical advice");
    await userEvent.click(confirm);
    expect(await screen.findByText("Nothing waits for a review.")).toBeTruthy();
    expect(s.last("POST", "/admin/findings/f1/review")!.body).toEqual({
      confirmed: true,
      note: "Real medical advice",
    });
    expect(s.last("GET", "/admin/findings")!.path).toBe("/admin/findings?status=open");
  });
});
