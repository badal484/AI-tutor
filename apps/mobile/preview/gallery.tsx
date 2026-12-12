import { LearnerCoreApi, type LiveHandlers, type LiveTransport, type Me } from "@ai-tutor/core";
import { createSampleWorld } from "@ai-tutor/core/sample";
import { FakeAuth } from "@ai-tutor/core/testing";
import type { InitialState } from "@react-navigation/native";
import { useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { App } from "../src/App";
import { Splash } from "../src/brand";
import type { PurchaseStore, StoreProduct, StorePurchase } from "../src/purchases";
import type { Services } from "../src/state";

/**
 * Every screen of the phone app, each running in its own phone frame with its own sample data. The
 * screens are the app's real React Native components, drawn in the browser by react-native-web, so
 * buttons work: start a lesson from Practice to hear (read) the scripted tutor.
 */

const W = 390;
const H = 844;
const INSETS = { top: 50, bottom: 30, left: 0, right: 0 };

/** A lesson caught mid-way through Part 2, for the live lesson frame. */
class SnapshotLesson implements LiveTransport {
  async connect(_url: string, _token: string, h: LiveHandlers) {
    h.onStatus("live");
    h.onUi({
      state: "p2_prep",
      part: 2,
      cue: {
        text: "Describe a place in your city that you like to visit.",
        points: ["where it is", "how often you go there", "what you do there", "and explain why you like it"],
      },
      timer: { name: "prep", ms: 60_000 },
      timer_ends_at: Date.now() + 48_000,
    });
    h.onCaption({
      who: "tutor",
      text: 'Nice, you used "there are" correctly that time. Now let\'s move to Part 2.',
      final: true,
    });
    h.onCaption({ who: "you", text: "Okay, I'm ready.", final: true });
    h.onCaption({
      who: "tutor",
      text: "Here is your cue card. You have one minute to prepare.",
      final: true,
    });
    h.onTutorSpeaking(true);
  }
  async setMuted() {}
  async disconnect() {}
}

/**
 * A pretend App Store for the preview: the sheet "succeeds" at once and the sample server turns the
 * product into an active plan, as the real server does with Apple's signed transaction.
 */
class PreviewStore implements PurchaseStore {
  readonly provider = "apple" as const;
  private readonly prices: Record<string, string> = {
    "com.aitutor.plus.month.in": "₹499",
    "com.aitutor.plus.year.in": "₹3,999",
  };
  async products(ids: string[]): Promise<StoreProduct[]> {
    return ids.filter((id) => this.prices[id]).map((id) => ({ id, price: this.prices[id]! }));
  }
  async buy(productId: string): Promise<StorePurchase> {
    return { productId, receipt: { provider: "apple", transaction_id: productId }, raw: null };
  }
  async finish(): Promise<void> {}
  async owned(): Promise<StorePurchase[]> {
    return [];
  }
  async manage(): Promise<void> {
    window.alert("On a phone this opens the App Store's subscriptions page.");
  }
}

function services(world: ReturnType<typeof createSampleWorld>, auth: FakeAuth, live?: () => LiveTransport) {
  let n = 0;
  const flags = new Map<string, string>();
  const s: Services = {
    api: new LearnerCoreApi({
      token: () => auth.token(),
      base: "https://demo.invalid",
      device: "ios",
      fetcher: world.fetcher,
      newId: () => `preview-${Date.now()}-${++n}`,
    }),
    live: live ?? (() => new world.ScriptedLesson()),
    openUrl: async (url) => void window.open(url, "_blank", "noopener"),
    // On a phone these open the share sheet and the app's settings; the preview has neither.
    share: async () => undefined,
    openSettings: async () => undefined,
    store: { get: async (k) => flags.get(k) ?? null, set: async (k, v) => void flags.set(k, v) },
    purchases: new PreviewStore(),
  };
  return s;
}

const started = {
  session: {
    id: "s9",
    mode: "ielts_coach" as const,
    status: "live" as const,
    end_reason: null,
    billable_s: 0,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    ended_at: null,
    report_status: "pending" as const,
  },
  livekit: { url: "wss://demo", room: "s9", token: "s9", expires_at: new Date().toISOString() },
  plan: { minutes: 10, questions: 6, intro_line: null },
  remaining_s: 420,
};

const tab = (name: string): InitialState => ({ routes: [{ name: "Tabs", state: { routes: [{ name }] } }] });
const over = (name: string, params?: object): InitialState => ({
  index: 1,
  routes: [{ name: "Tabs" }, { name, ...(params ? { params } : {}) }],
});

interface Frame {
  title: string;
  note: string;
  state?: InitialState;
  me?: (m: Me) => Me;
  signedOut?: boolean;
  live?: () => LiveTransport;
  splash?: boolean;
}

const SECTIONS: { title: string; frames: Frame[] }[] = [
  {
    title: "Getting started",
    frames: [
      { title: "Splash", note: "The opening screen. It replays here; tap it to skip", splash: true },
      { title: "Sign in", note: "Email code or Google", signedOut: true },
      {
        title: "Before we start",
        note: "AI notice, age check and consents",
        state: { routes: [{ name: "Welcome" }] },
        me: (m) => ({ ...m, adult_confirmed: false, consents: { ...m.consents, terms: false } }),
      },
      {
        title: "Your goals",
        note: "Goal, exam date, target band, accent",
        state: { routes: [{ name: "Onboarding" }] },
        me: (m) => ({ ...m, profile: { ...m.profile, onboarding_done: false } }),
      },
    ],
  },
  {
    title: "Every day",
    frames: [
      { title: "Home", note: "Today's lesson, minutes, streak, exam countdown", state: tab("Home") },
      {
        title: "Practice",
        note: "Pick a lesson and see the plan. Start plays a sample lesson",
        state: tab("Practice"),
      },
      {
        title: "Live lesson",
        note: "Voice with the tutor, cue card, timer, captions",
        state: over("Live", { started }),
        live: () => new SnapshotLesson(),
      },
      { title: "Report", note: "Band, skills, each answer with fixes", state: over("Report", { id: "s1" }) },
    ],
  },
  {
    title: "Over time",
    frames: [
      { title: "History", note: "Every lesson and its report", state: tab("History") },
      { title: "Progress", note: "Band over time and by skill", state: tab("Progress") },
      { title: "What I remember", note: "Facts, mistakes, skills, settings", state: over("Memory") },
      { title: "Account", note: "Plan, minutes, privacy, data, delete", state: tab("Account") },
      { title: "Plans", note: "Monthly or yearly, bought through the phone's store", state: over("Plans") },
    ],
  },
];

function Phone({ frame }: { frame: Frame }) {
  // Built once per frame, so each phone keeps its own sample world as you tap around.
  const [setup] = useState(() => {
    const world = createSampleWorld(frame.me ? { me: frame.me } : {});
    const auth = new FakeAuth(frame.signedOut ? null : { id: "u1", email: "asha@example.com" });
    return { auth, svc: services(world, auth, frame.live) };
  });
  return (
    <figure style={css.figure}>
      <div style={css.phone}>
        <div style={css.screen}>
          <SafeAreaProvider
            initialMetrics={{ frame: { x: 0, y: 0, width: W, height: H }, insets: INSETS }}
            style={{ width: W, height: H }}
          >
            <View style={{ width: W, height: H }}>
              {frame.splash ? (
                <SplashLoop />
              ) : (
                <App
                  auth={setup.auth}
                  services={setup.svc}
                  {...(frame.state ? { initialState: frame.state } : {})}
                />
              )}
            </View>
          </SafeAreaProvider>
          <StatusBar dark={frame.title === "Live lesson" || Boolean(frame.splash)} />
          <div style={css.home} />
        </div>
      </div>
      <figcaption style={css.caption}>
        <strong style={{ fontSize: 16 }}>{frame.title}</strong>
        <span style={{ color: "#68708c", fontSize: 14 }}>{frame.note}</span>
      </figcaption>
    </figure>
  );
}

/** The splash on repeat: when it fades out, a fresh one starts a moment later. */
function SplashLoop() {
  const [round, setRound] = useState(0);
  return (
    <View style={{ width: W, height: H, backgroundColor: "#0c0e22" }}>
      <Splash key={round} onDone={() => window.setTimeout(() => setRound((r) => r + 1), 600)} />
    </View>
  );
}

function StatusBar({ dark }: { dark: boolean }) {
  const c = dark ? "#ffffff" : "#0e1124";
  return (
    <div style={{ ...css.status, color: c }} aria-hidden="true">
      <span>9:41</span>
      <div style={css.island} />
      <svg width="64" height="12" viewBox="0 0 64 12" fill={c}>
        <rect x="0" y="7" width="3" height="5" rx="1" />
        <rect x="5" y="5" width="3" height="7" rx="1" />
        <rect x="10" y="3" width="3" height="9" rx="1" />
        <rect x="15" y="0" width="3" height="12" rx="1" />
        <path d="M30 4.5a9 9 0 0 1 12 0l-1.4 1.4a7 7 0 0 0-9.2 0zM33 7.5a5 5 0 0 1 6 0L36 11z" />
        <rect x="46" y="1" width="16" height="10" rx="3" fill="none" stroke={c} strokeOpacity=".5" />
        <rect x="48" y="3" width="11" height="6" rx="1.5" />
      </svg>
    </div>
  );
}

function Gallery() {
  return (
    <main style={css.page}>
      <header style={css.header}>
        <p style={css.eyebrow}>Fluvera · iOS and Android</p>
        <h1 style={css.h1}>Phone app screens</h1>
        <p style={css.lead}>
          The real phone app screens with sample data. Each phone runs on its own, so you can tap through it:
          switch tabs, open a report, rate a correction, or start a lesson from Practice to play a short
          scripted lesson. Sign-in, voice and payments aren't connected here.
        </p>
      </header>
      {SECTIONS.map((s) => (
        <section key={s.title} style={{ marginBottom: 56 }}>
          <h2 style={css.h2}>{s.title}</h2>
          <div style={css.grid}>
            {s.frames.map((f) => (
              <Phone key={f.title} frame={f} />
            ))}
          </div>
        </section>
      ))}
    </main>
  );
}

const css: Record<string, CSSProperties> = {
  page: { maxWidth: 1760, margin: "0 auto", padding: "48px 28px 80px" },
  header: { maxWidth: 760, marginBottom: 40 },
  eyebrow: {
    margin: 0,
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: 1.2,
    textTransform: "uppercase",
    color: "#5b4cf5",
  },
  h1: { fontSize: 40, letterSpacing: -1.2, margin: "8px 0 12px" },
  lead: { fontSize: 17, lineHeight: 1.6, color: "#353a55", margin: 0 },
  h2: { fontSize: 22, letterSpacing: -0.4, margin: "0 0 20px" },
  grid: { display: "flex", flexWrap: "wrap", gap: 36 },
  figure: { margin: 0, display: "flex", flexDirection: "column", gap: 14, width: W + 24 },
  phone: {
    width: W + 24,
    height: H + 24,
    borderRadius: 62,
    background: "#0e1124",
    padding: 12,
    boxSizing: "border-box",
    boxShadow: "0 40px 80px -30px rgba(15,18,34,.45), inset 0 0 0 2px #2b2f3d",
  },
  screen: {
    position: "relative",
    width: W,
    height: H,
    borderRadius: 50,
    overflow: "hidden",
    background: "#f5f5fa",
    display: "flex",
    transform: "translateZ(0)",
  },
  status: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 50,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "0 30px 0 42px",
    fontSize: 16,
    fontWeight: 600,
    pointerEvents: "none",
    zIndex: 10,
  },
  island: {
    position: "absolute",
    left: "50%",
    top: 11,
    width: 122,
    height: 34,
    marginLeft: -61,
    borderRadius: 20,
    background: "#000",
  },
  home: {
    position: "absolute",
    bottom: 8,
    left: "50%",
    width: 134,
    height: 5,
    marginLeft: -67,
    borderRadius: 3,
    background: "rgba(15,18,34,.35)",
    pointerEvents: "none",
    zIndex: 10,
  },
  caption: { display: "flex", flexDirection: "column", gap: 4, padding: "0 8px" },
};

createRoot(document.getElementById("root")!).render(<Gallery />);
