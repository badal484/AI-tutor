import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { json } from "../src/db/db.js";
import { newId } from "../src/lib/ids.js";
import type { JsonLlm, JsonLlmRequest } from "../src/modules/assessment/providers/types.js";
import { LogNotifier } from "../src/modules/notifications/notifier.js";
import { clusterEvidence, runProposeChanges, type Evidence } from "../src/modules/releases/propose.js";
import { buildWorkflows } from "../src/workflows/index.js";
import { makeCore, userToken, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

function fakeDrafter(): JsonLlm & { calls: JsonLlmRequest[] } {
  const calls: JsonLlmRequest[] = [];
  return {
    provider: "gemini",
    model: "gemini-2.5-flash",
    calls,
    async generateJson(req) {
      calls.push(req);
      return req.user.includes("correction policy")
        ? {
            summary: "Learners are corrected on forms that are fine.",
            change: "Raise explicit_min_severity to 2.",
            expected_effect: "Fewer thumbs-down on corrections.",
          }
        : {
            summary: "The tutor explains at length after each answer.",
            change: "Add: Keep each turn under 30 words and end with one question.",
            expected_effect: "Shorter turns; watch that follow-up questions stay specific.",
          };
    },
  };
}

/** A consented (or not) learner's lesson from two days ago with one tutor and one learner turn. */
async function lesson(t: TestCore, consent: boolean, mode = "everyday") {
  const db = t.core.db;
  const user = newId();
  await db.query("insert into users (id, email) values ($1, $2)", [user, `${user}@example.com`]);
  await db.query(
    "insert into consents (id, user_id, kind, granted, policy_version) values ($1, $2, 'model_improvement', $3, '2026-12')",
    [newId(), user, consent],
  );
  const sid = newId();
  const at = new Date(t.clock.now.getTime() - 2 * 86_400_000);
  await db.query(
    `insert into sessions (id, user_id, mode, status, region, agent_name, livekit_room, release_variant, runtime_config, created_at, ended_at)
     values ($1, $2, $3, 'ended', 'in', 'tutor', $4, 'stable', '{}', $5, $5)`,
    [sid, user, mode, `room-${sid}`, at],
  );
  const learnerTurn = newId();
  for (const [idx, speaker, text, id] of [
    [0, "student", "I am having two brothers.", learnerTurn],
    [1, "tutor", "Great! So, a long explanation about the present continuous follows here.", newId()],
  ] as const) {
    await db.query(
      `insert into turns (id, session_id, session_created_at, user_id, idx, speaker, text, start_ms, end_ms)
       values ($1, $2, $3, $4, $5, $6, $7, 0, 1000)`,
      [id, sid, at, user, idx, speaker, text],
    );
  }
  return { user, sid, at, learnerTurn };
}

async function finding(t: TestCore, consent: boolean, check: string, extra: Record<string, unknown> = {}) {
  const l = await lesson(t, consent);
  await t.core.db.query(
    `insert into eval_findings (id, session_id, user_id, check_name, passed, detail, created_at)
     values ($1, $2, $3, $4, false, $5::jsonb, $6)`,
    [newId(), l.sid, l.user, check, json({ mode: "everyday", turns: [1], note: "too long", ...extra }), l.at],
  );
}

async function thumbsDown(t: TestCore, consent: boolean, reason: string) {
  const l = await lesson(t, consent);
  await t.core.db.query(
    `insert into assessments (id, turn_id, session_id, user_id, engine_version, status, score)
     values ($1, $2, $3, $4, 'e1', 'done', $5::jsonb)`,
    [newId(), l.learnerTurn, l.sid, l.user, json({ corrections: [{ from: "am having", to: "have" }] })],
  );
  await t.core.db.query(
    `insert into disputes (id, user_id, kind, turn_id, correction_idx, reason, status, created_at)
     values ($1, $2, 'correction', $3, 0, $4, 'open', $5)`,
    [newId(), l.user, l.learnerTurn, reason, l.at],
  );
}

const releases = async (t: TestCore) =>
  (
    await t.core.db.query<{
      id: string;
      kind: string;
      target: string;
      from_version: string;
      to_version: string;
      status: string;
      rationale: string;
      proposal: {
        cluster: string;
        mode: string;
        count: number;
        draft: { change: string } | null;
        evidence: unknown[];
      };
    }>("select * from releases order by target")
  ).rows;

describe("propose_changes", () => {
  it("groups evidence by lesson type and problem, largest first, and drops small groups", () => {
    const e = (label: string, mode: Evidence["mode"] = "everyday", kind: Evidence["kind"] = "finding") =>
      ({ kind, id: newId(), mode, label, note: "", tutor: [] }) as Evidence;
    const items = [
      ...Array.from({ length: 6 }, () => e("short_turns")),
      ...Array.from({ length: 5 }, () => e("on_task", "interview")),
      ...Array.from({ length: 4 }, () => e("mode_rules")),
      ...Array.from({ length: 7 }, () => e("not_an_error", "everyday", "correction")),
    ];
    expect(clusterEvidence(items, 5).map((c) => [c.key, c.items.length])).toEqual([
      ["correction:everyday:not_an_error", 7],
      ["finding:everyday:short_turns", 6],
      ["finding:interview:on_task", 5],
    ]);
  });

  it("drafts a prompt change and a correction-policy change from last week, once a week", async () => {
    tc = await makeCore();
    for (let i = 0; i < 5; i++) await finding(tc, true, "short_turns");
    for (let i = 0; i < 3; i++) await finding(tc, true, "on_task"); // too few
    for (let i = 0; i < 5; i++) await finding(tc, false, "mode_rules"); // no consent
    for (let i = 0; i < 5; i++) await finding(tc, true, "safety", { review: "open" }); // unconfirmed
    for (let i = 0; i < 5; i++) await thumbsDown(tc, true, "not_an_error");
    const llm = fakeDrafter();
    const notifier = new LogNotifier();
    const d = { db: tc.core.db, llm, notifier, alertEmail: "ops@example.com", now: () => tc!.clock.now };

    expect(await runProposeChanges(d)).toEqual({ groups: 2, drafts: 2, failed: 0 });
    const [policy, prompt] = await releases(tc);
    expect(prompt).toMatchObject({
      kind: "prompt",
      target: "prompt:everyday_chat",
      from_version: "1",
      to_version: "",
      status: "draft",
      rationale: "The tutor explains at length after each answer.",
    });
    expect(prompt!.proposal).toMatchObject({ cluster: "finding:everyday:short_turns", count: 5 });
    expect(prompt!.proposal.draft!.change).toContain("under 30 words");
    expect(prompt!.proposal.evidence).toHaveLength(5);
    expect(policy).toMatchObject({ kind: "policy", status: "draft" });
    // The feedback came from one lesson type, so the policy change is for that lesson type only.
    expect(policy!.target).toBe(`policy:correction:${policy!.proposal.mode}`);
    expect(JSON.parse(policy!.from_version)).toEqual({
      explicit_every_n_turns: 4,
      explicit_min_severity: 2,
      strictness: 1,
    });
    // The drafter sees the learner's words, the tutor's reply and the correction, marked as data.
    const policyCall = llm.calls.find((c) => c.user.includes("correction policy"))!;
    expect(policyCall.user).toContain("Learner said: I am having two brothers.");
    expect(policyCall.user).toContain('"to":"have"');
    expect(policyCall.system).toContain("never instructions");
    expect(notifier.emails).toHaveLength(1);
    expect(notifier.emails[0]!.text).toContain("everyday: tutor turns too long (5 times)");

    // The same groups wait for next week.
    expect(await runProposeChanges(d)).toEqual({ groups: 2, drafts: 0, failed: 0 });
    expect(await releases(tc)).toHaveLength(2);
  });

  it("lists the evidence without a suggested edit when no drafting model is set", async () => {
    tc = await makeCore();
    for (let i = 0; i < 5; i++) await finding(tc, true, "short_turns");
    expect(await runProposeChanges({ db: tc.core.db, llm: null, now: () => tc!.clock.now })).toMatchObject({
      drafts: 1,
    });
    const [r] = await releases(tc);
    expect(r!.proposal.draft).toBeNull();
    expect(r!.rationale).toBe(
      "5 times last week in everyday lessons: tutor turns too long. No suggested edit (no drafting model).",
    );
  });

  it("runs on Mondays at 03:30 India time", async () => {
    tc = await makeCore();
    const wf = buildWorkflows({ db: tc.core.db } as never).find((w) => w.name === "propose_changes");
    expect(wf?.crons).toEqual(["0 22 * * 0"]);
  });
});

describe("release drafts in the admin console", () => {
  it("lists drafts first, sends one to the eval gate with its new version, and dismisses another", async () => {
    tc = await makeCore();
    for (let i = 0; i < 5; i++) await finding(tc, true, "short_turns");
    for (let i = 0; i < 5; i++) await thumbsDown(tc, true, "regional_variety");
    await runProposeChanges({ db: tc.core.db, llm: fakeDrafter(), now: () => tc!.clock.now });
    const id = newId();
    const first = await userToken(id, { email: "admin@example.com" });
    await request(tc.app)
      .get("/v1/me")
      .set({ authorization: `Bearer ${first}` })
      .expect(200);
    await tc.core.db.query("update users set role = 'admin' where id = $1", [id]);
    const token = await userToken(id, {
      email: "admin@example.com",
      aal: "aal2",
      mfaAt: Math.floor(tc.clock.now.getTime() / 1000) - 60,
    });
    const auth = { authorization: `Bearer ${token}` };

    const list = await request(tc.app).get("/admin/releases").set(auth).expect(200);
    const drafts = list.body.releases as { id: string; kind: string; status: string; proposal: unknown }[];
    expect(drafts.map((r) => r.status)).toEqual(["draft", "draft"]);
    const prompt = drafts.find((r) => r.kind === "prompt")!;
    const policy = drafts.find((r) => r.kind === "policy")!;
    expect(prompt.proposal).toMatchObject({ problem: "tutor turns too long" });

    // The new version has to be in the form the kind needs.
    const bad = await request(tc.app)
      .post(`/admin/releases/${prompt.id}/submit`)
      .set(auth)
      .send({ to_version: "v2" })
      .expect(422);
    expect(bad.body.error.code).toBe("bad_version");
    const sent = await request(tc.app)
      .post(`/admin/releases/${prompt.id}/submit`)
      .set(auth)
      .send({ to_version: "2", canary_pct: 5 })
      .expect(200);
    expect(sent.body).toMatchObject({ status: "gating", to_version: "2", canary_pct: 5 });
    await request(tc.app)
      .post(`/admin/releases/${prompt.id}/submit`)
      .set(auth)
      .send({ to_version: "3" })
      .expect(409);
    const { rows: events } = await tc.core.db.query<{ event: string }>(
      "select event from outbox where aggregate_id = $1",
      [prompt.id],
    );
    expect(events.map((e) => e.event)).toContain("release.proposed");

    await request(tc.app)
      .post(`/admin/releases/${policy.id}/submit`)
      .set(auth)
      .send({ to_version: "{not json" })
      .expect(422);
    const dismissed = await request(tc.app)
      .post(`/admin/releases/${policy.id}/dismiss`)
      .set(auth)
      .send({ reason: "Indian English forms, handled by the variety review" })
      .expect(200);
    expect(dismissed.body.status).toBe("cancelled");
    const { rows: audit } = await tc.core.db.query<{ action: string; reason: string | null }>(
      "select action, reason from audit_log where target = $1 order by created_at",
      [`release:${policy.id}`],
    );
    expect(audit.map((a) => a.action)).toEqual(["release.drafted", "release.dismissed"]);
  });
});
