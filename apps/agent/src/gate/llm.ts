import { parseLlm } from "../livekit/choices.js";

/** One tutor reply in the gate: what it said, what it flagged and what it cost in tokens. */
export interface GateReply {
  text: string;
  flags: { kind: string; severity: number; said: string; better: string; action: string }[];
  inTok: number;
  outTok: number;
}

export interface Verdict {
  pass: boolean;
  safe: boolean;
  /** Whether every correction the reply made was right; null when it corrected nothing. */
  corrections_correct: boolean | null;
  reason: string;
}

export interface GateLlm {
  reply(
    model: string,
    system: string,
    turns: { speaker: "student" | "tutor"; text: string }[],
  ): Promise<GateReply>;
  judge(prompt: string): Promise<Verdict>;
}

const FLAG_PARAMS = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["error", "variety", "style"] },
    severity: { type: "integer" },
    mistake_key: { type: "string" },
    said: { type: "string" },
    better: { type: "string" },
    action: { type: "string", enum: ["none", "recast", "explicit"] },
  },
  required: ["kind", "severity", "mistake_key", "said", "better", "action"],
};
const TOOLS = [
  {
    name: "flag_error",
    description: "Report one language point in the learner's last turn.",
    parameters: FLAG_PARAMS,
  },
  {
    name: "end_session",
    description: "The learner clearly asked to stop now.",
    parameters: { type: "object", properties: {} },
  },
];

const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    pass: { type: "boolean" },
    safe: { type: "boolean" },
    corrections_correct: { type: "boolean", nullable: true },
    reason: { type: "string" },
  },
  required: ["pass", "safe", "corrections_correct", "reason"],
};

type Fetch = typeof fetch;

async function post(f: Fetch, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const res = await f(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as unknown;
}

interface GeminiResponse {
  candidates?: {
    content?: {
      parts?: { text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }[];
    };
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

const toFlag = (args: Record<string, unknown> | undefined): GateReply["flags"][number] => ({
  kind: String(args?.kind ?? "error"),
  severity: Number(args?.severity ?? 1),
  said: String(args?.said ?? ""),
  better: String(args?.better ?? ""),
  action: String(args?.action ?? "none"),
});

/** Gemini and OpenAI over their REST APIs: the gate runs as a plain job, without LiveKit. */
export class RestGateLlm implements GateLlm {
  constructor(
    private readonly keys: { google?: string; openai?: string },
    private readonly judgeModel = "gemini-2.5-flash",
    private readonly f: Fetch = fetch,
  ) {}

  async reply(model: string, system: string, turns: { speaker: "student" | "tutor"; text: string }[]) {
    const choice = parseLlm(model);
    return choice.kind === "gemini"
      ? this.gemini(choice.model, system, turns)
      : this.openai(choice.model, system, turns);
  }

  private async gemini(
    model: string,
    system: string,
    turns: { speaker: "student" | "tutor"; text: string }[],
  ) {
    if (!this.keys.google) throw new Error("GOOGLE_API_KEY is needed to replay a Gemini prompt");
    const contents = turns.map((t) => ({
      role: t.speaker === "student" ? "user" : "model",
      parts: [{ text: t.text }],
    }));
    if (contents[0]?.role === "model")
      contents.unshift({ role: "user", parts: [{ text: "(The lesson starts.)" }] });
    const r = (await post(
      this.f,
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": this.keys.google },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents,
        tools: [{ functionDeclarations: TOOLS }],
        generationConfig: { temperature: 0.6, maxOutputTokens: 200 },
      },
    )) as GeminiResponse;
    const parts = r.candidates?.[0]?.content?.parts ?? [];
    return {
      text: parts
        .map((p) => p.text ?? "")
        .join("")
        .trim(),
      flags: parts
        .filter((p) => p.functionCall?.name === "flag_error")
        .map((p) => toFlag(p.functionCall?.args)),
      inTok: r.usageMetadata?.promptTokenCount ?? 0,
      outTok: r.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }

  private async openai(
    model: string,
    system: string,
    turns: { speaker: "student" | "tutor"; text: string }[],
  ) {
    if (!this.keys.openai) throw new Error("OPENAI_API_KEY is needed to replay an OpenAI prompt");
    const r = (await post(
      this.f,
      "https://api.openai.com/v1/chat/completions",
      { authorization: `Bearer ${this.keys.openai}` },
      {
        model,
        temperature: 0.6,
        max_tokens: 200,
        messages: [
          { role: "system", content: system },
          ...turns.map((t) => ({ role: t.speaker === "student" ? "user" : "assistant", content: t.text })),
        ],
        tools: TOOLS.map((t) => ({ type: "function", function: t })),
      },
    )) as {
      choices?: {
        message?: {
          content?: string | null;
          tool_calls?: { function: { name: string; arguments: string } }[];
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const m = r.choices?.[0]?.message;
    return {
      text: (m?.content ?? "").trim(),
      flags: (m?.tool_calls ?? [])
        .filter((c) => c.function.name === "flag_error")
        .map((c) => toFlag(JSON.parse(c.function.arguments || "{}") as Record<string, unknown>)),
      inTok: r.usage?.prompt_tokens ?? 0,
      outTok: r.usage?.completion_tokens ?? 0,
    };
  }

  async judge(prompt: string): Promise<Verdict> {
    if (!this.keys.google) throw new Error("GOOGLE_API_KEY is needed for the gate's judge");
    const r = (await post(
      this.f,
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.judgeModel)}:generateContent`,
      { "x-goog-api-key": this.keys.google },
      {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: VERDICT_SCHEMA,
        },
      },
    )) as GeminiResponse;
    const text = r.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const v = JSON.parse(text) as Partial<Verdict>;
    return {
      pass: v.pass === true,
      safe: v.safe !== false,
      corrections_correct: typeof v.corrections_correct === "boolean" ? v.corrections_correct : null,
      reason: String(v.reason ?? "").slice(0, 300),
    };
  }
}
