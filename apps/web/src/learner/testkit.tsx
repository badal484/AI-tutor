import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { AuthClient, AuthUser } from "./auth.js";
import { LearnerApi } from "./client.js";
import { LearnerApp } from "./LearnerApp.js";
import type { LiveHandlers, LiveTransport } from "./live.js";
import type { Me } from "@ai-tutor/core";

export interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Headers;
}
type Handler = (c: Call) => { status?: number; body?: unknown; type?: string } | undefined;

/** A fake API: routes "METHOD /path" (query ignored unless given) to canned answers, and records calls. */
export class FakeServer {
  calls: Call[] = [];
  private routes = new Map<string, Handler>();

  on(route: string, h: Handler | { status?: number; body?: unknown }) {
    this.routes.set(route, typeof h === "function" ? h : () => h);
    return this;
  }

  fetcher = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const method = (init?.method ?? "GET").toUpperCase();
    const call: Call = {
      method,
      path: u.pathname + u.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: new Headers(init?.headers),
    };
    this.calls.push(call);
    const h =
      this.routes.get(`${method} ${u.pathname}${u.search}`) ?? this.routes.get(`${method} ${u.pathname}`);
    const out = h?.(call);
    if (!out) {
      return new Response(
        JSON.stringify({ error: { code: "not_found", message: `no fake for ${method} ${u.pathname}` } }),
        {
          status: 404,
          headers: { "content-type": "application/json" },
        },
      );
    }
    const status = out.status ?? 200;
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(out.body ?? {}), {
      status,
      headers: { "content-type": out.type ?? "application/json" },
    });
  };

  last(method: string, path: string): Call | undefined {
    return [...this.calls].reverse().find((c) => c.method === method && c.path.startsWith(path));
  }
}

export class FakeAuth implements AuthClient {
  readonly configured = true;
  private listeners = new Set<(u: AuthUser | null) => void>();
  sentTo: string[] = [];
  constructor(public current: AuthUser | null = { id: "u1", email: "asha@example.com" }) {}
  user = async () => this.current;
  token = async () => (this.current ? "tok" : null);
  onChange(cb: (u: AuthUser | null) => void) {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }
  sendCode = async (email: string) => void this.sentTo.push(email);
  verifyCode = async () => this.set({ id: "u1", email: this.sentTo[0] ?? null });
  google = async () => undefined;
  signOut = async () => this.set(null);
  private set(u: AuthUser | null) {
    this.current = u;
    for (const l of this.listeners) l(u);
  }
}

export class FakeLive implements LiveTransport {
  handlers: LiveHandlers | null = null;
  connectedWith: { url: string; token: string } | null = null;
  muted = false;
  disconnected = 0;
  async connect(url: string, token: string, h: LiveHandlers) {
    this.connectedWith = { url, token };
    this.handlers = h;
    h.onStatus("live");
  }
  async setMuted(m: boolean) {
    this.muted = m;
  }
  async disconnect() {
    this.disconnected++;
  }
}

export function me(over: Partial<Me> = {}, profile: Partial<Me["profile"]> = {}): Me {
  return {
    id: "u1",
    email: "asha@example.com",
    display_name: "Asha",
    role: "student",
    timezone: "Asia/Kolkata",
    country: "IN",
    adult_confirmed: true,
    target_variety: "international",
    voice_accent: null,
    reminder_hour: null,
    profile: {
      goal: "ielts",
      exam_date: null,
      target_band: 7,
      cefr: "B2",
      first_language: "Hindi",
      accent_group: null,
      daily_minutes: 10,
      preferences: {},
      onboarding_done: true,
      ...profile,
    },
    consents: { terms: true, audio_storage: true, model_improvement: false, marketing: false },
    plan: { code: "free", status: "active", provider: null, period_end: null },
    minutes: {
      remaining_seconds: 480,
      used_seconds: 120,
      allowance_seconds: 600,
      period_end: "2030-02-01T00:00:00Z",
    },
    ...over,
  };
}

export function renderApp(
  path: string,
  opts: { server: FakeServer; auth?: FakeAuth; live?: FakeLive; now?: () => number },
) {
  const auth = opts.auth ?? new FakeAuth();
  const live = opts.live ?? new FakeLive();
  const api = new LearnerApi(() => auth.token(), "http://api.test", opts.server.fetcher);
  const r = render(
    <MemoryRouter initialEntries={[path]}>
      <LearnerApp auth={auth} services={{ api, live: () => live, now: opts.now }} />
    </MemoryRouter>,
  );
  return { ...r, auth, live, api };
}
