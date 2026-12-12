import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router";
import { AuthContext, useAuth, type AuthClient, type AuthUser } from "./auth.js";
import { LearnerApi } from "./client.js";
import { i18n } from "./i18n.js";
import { LazyLiveKitTransport } from "./live.js";
import { Account } from "./pages/Account.js";
import { History } from "./pages/History.js";
import { Home } from "./pages/Home.js";
import { Live } from "./pages/Live.js";
import { Memory } from "./pages/Memory.js";
import { Onboarding } from "./pages/Onboarding.js";
import { Plans } from "./pages/Plans.js";
import { Practice } from "./pages/Practice.js";
import { Progress } from "./pages/Progress.js";
import { Report } from "./pages/Report.js";
import { SignIn } from "./pages/SignIn.js";
import { Welcome } from "./pages/Welcome.js";
import { Icon, Logo } from "./icons.js";
import { SplashGate } from "./Splash.js";
import {
  ErrorNote,
  Loading,
  MeContext,
  minutes,
  ServicesContext,
  useApi,
  useMe,
  type Services,
} from "./state.js";
import { Avatar, Bar, planLabel } from "./ui.js";
import type { Me } from "@ai-tutor/core";

/** The learner web app. `auth` and `services` are injectable so tests run without Supabase or LiveKit. */
export function LearnerApp({ auth, services }: { auth: AuthClient; services?: Services }) {
  const svc = useMemo<Services>(
    () => services ?? { api: new LearnerApi(() => auth.token()), live: () => new LazyLiveKitTransport() },
    [auth, services],
  );
  return (
    <I18nextProvider i18n={i18n}>
      <AuthContext.Provider value={auth}>
        <ServicesContext.Provider value={svc}>
          <SplashGate>
            <SignedIn>
              <Routes>
                <Route element={<MeGate />}>
                  <Route path="welcome" element={<Welcome />} />
                  <Route path="onboarding" element={<Onboarding />} />
                  <Route path="live/:id" element={<Live />} />
                  <Route element={<Shell />}>
                    <Route index element={<Home />} />
                    <Route path="practice" element={<Practice />} />
                    <Route path="sessions" element={<History />} />
                    <Route path="sessions/:id" element={<Report />} />
                    <Route path="progress" element={<Progress />} />
                    <Route path="memory" element={<Memory />} />
                    <Route path="account" element={<Account />} />
                    <Route path="plans" element={<Plans />} />
                  </Route>
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </SignedIn>
          </SplashGate>
        </ServicesContext.Provider>
      </AuthContext.Provider>
    </I18nextProvider>
  );
}

function SignedIn({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void auth.user().then((u) => live && setUser(u));
    const off = auth.onChange((u) => live && setUser(u));
    return () => {
      live = false;
      off();
    };
  }, [auth]);
  if (user === undefined) return <Loading />;
  if (!user)
    return (
      <main className="learner">
        <SignIn />
      </main>
    );
  // Keyed on the user, so signing in as someone else starts from a clean slate.
  return <div key={user.id}>{children}</div>;
}

/** Loads the learner; sends them to the age check and consents, then onboarding, before anything else. */
function MeGate() {
  const api = useApi();
  const loc = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const refresh = useCallback(async () => setMe(await api.me()), [api]);
  useEffect(() => {
    refresh().catch((e: Error) => setError(e));
  }, [refresh]);
  if (error) return <ErrorNote error={error} retry={() => void refresh().catch(setError)} />;
  if (!me) return <Loading />;
  const path = loc.pathname;
  const needsWelcome = !me.adult_confirmed || !me.consents.terms;
  if (needsWelcome && path !== "/welcome") return <Navigate to="/welcome" replace />;
  if (!needsWelcome && !me.profile.onboarding_done && path !== "/onboarding")
    return <Navigate to="/onboarding" replace />;
  return (
    <MeContext.Provider value={{ me, refresh }}>
      <main className="learner">
        <Outlet />
      </main>
    </MeContext.Provider>
  );
}

const NAV = [
  ["/", "nav.home", "home"],
  ["/practice", "nav.practice", "mic"],
  ["/sessions", "nav.history", "clock"],
  ["/progress", "nav.progress", "trend"],
  ["/memory", "nav.memory", "brain"],
  ["/account", "nav.account", "user"],
] as const;

/**
 * The signed-in frame. One navigation list serves every width: a sidebar on wide screens, a floating
 * tab bar on phones (styles.css), so each page has exactly one link of each name.
 */
function Shell() {
  const { t } = useTranslation();
  const auth = useAuth();
  const { me } = useMe();
  const signOut = () => void auth.signOut();
  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand" aria-label={t("app.name")}>
          <Logo size={30} />
          <span>{t("app.name")}</span>
        </NavLink>
        <button type="button" className="icon-btn" aria-label={t("nav.signOut")} onClick={signOut}>
          <Icon name="logout" />
        </button>
      </header>
      <aside className="sidebar">
        <div className="brand" aria-hidden="true">
          <Logo size={34} />
          <span>{t("app.name")}</span>
        </div>
        <nav className="sidenav">
          {NAV.map(([to, key, icon]) => (
            <NavLink key={to} to={to} end={to === "/"}>
              <Icon name={icon} />
              <span>{t(key)}</span>
            </NavLink>
          ))}
        </nav>
        <div className="side-foot">
          <div className="plan-chip">
            <div className="spread">
              <strong>{t("account.planName", { plan: planLabel(me.plan.code) })}</strong>
              <span>{minutes(me.minutes.remaining_seconds)} min</span>
            </div>
            <Bar value={me.minutes.remaining_seconds} max={me.minutes.allowance_seconds} />
            <span>{t("home.minutesLabel")}</span>
            <NavLink to="/plans" className="chip-link">
              {me.plan.code === "free" ? t("billing.seePlans") : t("billing.manage")}
            </NavLink>
          </div>
          <div className="user-row">
            <Avatar name={me.display_name ?? me.email} />
            <span className="grow">
              <strong>{me.display_name ?? t("home.helloNoName")}</strong>
              {me.email && <small>{me.email}</small>}
            </span>
            <button type="button" className="icon-btn" aria-label={t("nav.signOut")} onClick={signOut}>
              <Icon name="logout" />
            </button>
          </div>
        </div>
      </aside>
      <div className="content">
        <div className="page">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
