/**
 * The offline gate runner (LLD offline gates): claims each release waiting for its gate, replays recent
 * answers and the built-in personas through the stable and candidate prompts, judges every reply and
 * posts the metrics; the API decides pass or fail. Run it on a schedule, e.g. every 15 minutes:
 *   npm run gate                  (development)
 *   node dist/src/gate/main.js    (the built agent image)
 * Needs API_BASE_URL, INTERNAL_SERVICE_SECRET and GOOGLE_API_KEY (OPENAI_API_KEY for OpenAI prompts).
 * GATE_JUDGE_MODEL picks the judge (default gemini-2.5-flash).
 */
import { signServiceToken } from "../api/token.js";
import { RestGateLlm } from "./llm.js";
import { runGate, type GateClaim } from "./run.js";

const base = process.env.API_BASE_URL?.replace(/\/$/, "");
const secret = process.env.INTERNAL_SERVICE_SECRET;
if (!base || !secret || secret.length < 16) {
  console.error("error: set API_BASE_URL and INTERNAL_SERVICE_SECRET (see apps/agent/.env.example)");
  process.exit(1);
}

const call = async (path: string, body?: unknown) => {
  const res = await fetch(`${base}/internal/gate${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${signServiceToken(secret, { sid: "gate", epoch: null })}`,
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json()) as unknown;
  if (!res.ok) throw new Error(`the API answered ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return json;
};

const llm = new RestGateLlm(
  { google: process.env.GOOGLE_API_KEY, openai: process.env.OPENAI_API_KEY },
  process.env.GATE_JUDGE_MODEL ?? "gemini-2.5-flash",
);

let done = 0;
for (;;) {
  const claim = (await call("/claim")) as GateClaim;
  if (!claim.release) break;
  const r = claim.release;
  console.log(
    `gating ${r.target} ${r.from_version} -> ${r.to_version} (${claim.cases?.length ?? 0} replayed answers)`,
  );
  const result = await runGate(claim, llm);
  const out = (await call(`/${encodeURIComponent(r.id)}/result`, result)) as {
    status: string;
    passed: boolean;
  };
  console.log(`  ${out.passed ? "passed" : "did not pass"}: the release is now ${out.status}`);
  done++;
}
console.log(done ? `gated ${done} release(s)` : "nothing waiting for the gate");
