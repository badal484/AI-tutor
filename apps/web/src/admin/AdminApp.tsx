import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { Navigate, NavLink, Outlet, Route, Routes, useNavigate } from "react-router";
import type { AuthClient, AuthUser } from "@ai-tutor/core";
import { AuthContext, useAuth } from "../learner/auth.js";
import { i18n } from "../learner/i18n.js";
import { GoogleG, Icon, Logo, type IconName } from "../learner/icons.js";
import { AdminApi, AdminFailure, type Role, type StaffMe } from "./api.js";
import { MfaContext, useMfa, type MfaClient } from "./mfa.js";
import { Audit } from "./pages/Audit.js";
import { Config } from "./pages/Config.js";
import { Costs } from "./pages/Costs.js";
import { Disputes } from "./pages/Disputes.js";
import { Grading } from "./pages/Grading.js";
import { Findings } from "./pages/Findings.js";
import { Releases } from "./pages/Releases.js";
import { UserPage, Users } from "./pages/Users.js";
import "./admin.css";

interface Staff {
  api: AdminApi;
  me: StaffMe;
  /** Runs a step that needs a recent second factor, asking for a code first when the API says it's stale. */
  stepUp<T>(f: () => Promise<T>): Promise<T>;
}
const StaffContext = createContext<Staff | null>(null);
export function useStaff(): Staff {
  const s = useContext(StaffContext);
  if (!s) throw new Error("StaffContext missing");
  return s;
}

export const NAV: { to: string; label: string; icon: IconName; roles: Role[] }[] = [
  { to: "users", label: "Learners", icon: "user", roles: ["support", "admin"] },
  { to: "grading", label: "Grading", icon: "edit", roles: ["grader", "admin"] },
  { to: "disputes", label: "Disputes", icon: "flag", roles: ["admin"] },
  { to: "releases", label: "Releases", icon: "sparkle", roles: ["admin"] },
  { to: "findings", label: "Findings", icon: "target", roles: ["admin"] },
  { to: "config", label: "Settings", icon: "compass", roles: ["admin"] },
  { to: "costs", label: "Costs", icon: "chart", roles: ["admin"] },
  { to: "audit", label: "Audit log", icon: "shield", roles: ["admin"] },
];

/**
 * The staff console at /admin: support, graders and admins. Google sign-in, then an authenticator-app
 * code, then only the pages the staff member's role allows (the API checks every call again).
 */
export function AdminApp({ auth, mfa, api }: { auth: AuthClient; mfa: MfaClient; api?: AdminApi }) {
  const client = useMemo(() => api ?? new AdminApi(() => auth.token()), [api, auth]);
  return (
    <I18nextProvider i18n={i18n}>
      <AuthContext.Provider value={auth}>
        <MfaContext.Provider value={mfa}>
          <StaffGate api={client} />
        </MfaContext.Provider>
      </AuthContext.Provider>
    </I18nextProvider>
  );
}

function StaffGate({ api }: { api: AdminApi }) {
  const auth = useAuth();
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  const [me, setMe] = useState<StaffMe | null>(null);
  const [problem, setProblem] = useState<AdminFailure | Error | null>(null);
  const [stepUpAsk, setStepUpAsk] = useState<{ resolve: () => void; reject: (e: Error) => void } | null>(
    null,
  );

  useEffect(() => {
    let live = true;
    void auth.user().then((u) => live && setUser(u));
    const off = auth.onChange((u) => live && setUser(u));
    return () => {
      live = false;
      off();
    };
  }, [auth]);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setMe(await api.me());
    } catch (e) {
      setMe(null);
      setProblem(e as Error);
    }
  }, [api]);
  useEffect(() => {
    if (user) void load();
    else setMe(null);
  }, [user, load]);

  const stepUp = useCallback(async <T,>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (!(e instanceof AdminFailure && (e.code === "mfa_stale" || e.code === "mfa_required"))) throw e;
      await new Promise<void>((resolve, reject) => setStepUpAsk({ resolve, reject }));
      return f();
    }
  }, []);

  if (user === undefined) return <Frame>Loading…</Frame>;
  if (!user) return <StaffSignIn />;
  if (problem instanceof AdminFailure && problem.code === "mfa_required")
    return <SecondFactor onDone={() => void load()} />;
  if (problem instanceof AdminFailure && (problem.code === "forbidden" || problem.status === 403))
    return <NoAccess email={user.email} />;
  if (problem)
    return (
      <Frame>
        <p className="error" role="alert">
          {problem.message}{" "}
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      </Frame>
    );
  if (!me) return <Frame>Loading…</Frame>;

  return (
    <StaffContext.Provider value={{ api, me, stepUp }}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Navigate to={firstPage(me.role)} replace />} />
          {allowed(me.role, "users") && <Route path="users" element={<Users />} />}
          {allowed(me.role, "users") && <Route path="users/:id" element={<UserPage />} />}
          {allowed(me.role, "grading") && <Route path="grading" element={<Grading />} />}
          {allowed(me.role, "disputes") && <Route path="disputes" element={<Disputes />} />}
          {allowed(me.role, "releases") && <Route path="releases" element={<Releases />} />}
          {allowed(me.role, "findings") && <Route path="findings" element={<Findings />} />}
          {allowed(me.role, "config") && <Route path="config" element={<Config />} />}
          {allowed(me.role, "costs") && <Route path="costs" element={<Costs />} />}
          {allowed(me.role, "audit") && <Route path="audit" element={<Audit />} />}
          <Route path="*" element={<Navigate to={firstPage(me.role)} replace />} />
        </Route>
      </Routes>
      {stepUpAsk && (
        <div className="dialog-backdrop" role="presentation">
          <div className="dialog" role="dialog" aria-modal="true" aria-label="Confirm it's you">
            <SecondFactor
              compact
              onDone={() => {
                stepUpAsk.resolve();
                setStepUpAsk(null);
              }}
              onCancel={() => {
                stepUpAsk.reject(new Error("Cancelled"));
                setStepUpAsk(null);
              }}
            />
          </div>
        </div>
      )}
    </StaffContext.Provider>
  );
}

const allowed = (role: Role, page: string) => NAV.some((n) => n.to === page && n.roles.includes(role));
const firstPage = (role: Role) => NAV.find((n) => n.roles.includes(role))?.to ?? "users";

function Shell() {
  const auth = useAuth();
  const { me } = useStaff();
  const items = NAV.filter((n) => n.roles.includes(me.role));
  return (
    <main className="learner admin-app">
      <div className="app">
        <header className="topbar">
          <span className="brand">
            <Logo size={28} />
            <span>Staff</span>
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Sign out"
            onClick={() => void auth.signOut()}
          >
            <Icon name="logout" />
          </button>
        </header>
        <aside className="sidebar">
          <div className="brand" aria-hidden="true">
            <Logo size={32} />
            <span>Staff console</span>
          </div>
          <nav className="sidenav" aria-label="Staff pages">
            {items.map((n) => (
              <NavLink key={n.to} to={n.to}>
                <Icon name={n.icon} />
                <span>{n.label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="side-foot">
            <div className="user-row">
              <span className="grow">
                <strong>{me.email ?? me.id}</strong>
                <small className="role-tag">{me.role}</small>
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Sign out"
                onClick={() => void auth.signOut()}
              >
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
    </main>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <main className="learner admin-app">
      <div className="staff-gate">
        <span className="brand">
          <Logo size={32} />
          <span>Staff console</span>
        </span>
        {children}
      </div>
    </main>
  );
}

function StaffSignIn() {
  const auth = useAuth();
  const [error, setError] = useState<string | null>(null);
  return (
    <Frame>
      <h1 className="display">Sign in to the staff console</h1>
      <p className="muted">Use your work Google account. You'll confirm with your authenticator app next.</p>
      <button
        type="button"
        className="google lg block"
        disabled={!auth.configured}
        onClick={() => void auth.google().catch((e: Error) => setError(e.message))}
      >
        <GoogleG size={20} />
        Continue with Google
      </button>
      {!auth.configured && <p className="error">Sign-in isn't set up in this build yet.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Frame>
  );
}

function NoAccess({ email }: { email: string | null }) {
  const auth = useAuth();
  const navigate = useNavigate();
  return (
    <Frame>
      <h1 className="display">This account has no staff access</h1>
      <p className="muted">
        {email ?? "This account"} isn't set up as support, grader or admin. An admin can give it a role.
      </p>
      <div className="actions">
        <button type="button" className="secondary" onClick={() => void auth.signOut()}>
          Use another account
        </button>
        <button type="button" className="ghost" onClick={() => void navigate("/", { replace: true })}>
          Go to the learner app
        </button>
      </div>
    </Frame>
  );
}

/** Enter a code from the authenticator app, setting one up first if there's none yet. */
function SecondFactor({
  onDone,
  onCancel,
  compact,
}: {
  onDone: () => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const mfa = useMfa();
  const [factor, setFactor] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const verified = (await mfa.factors()).find((f) => f.status === "verified");
        if (!live) return;
        if (verified) setFactor(verified.id);
        else {
          const e = await mfa.enroll();
          if (!live) return;
          setFactor(e.id);
          setSetup({ qr: e.qr, secret: e.secret });
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [mfa]);

  const submit = async () => {
    if (!factor) return;
    setBusy(true);
    setError(null);
    try {
      await mfa.verify(factor, code.trim());
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const body = (
    <form
      className="mfa"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h1 className={compact ? undefined : "display"}>
        {compact ? "Confirm it's you" : setup ? "Set up your authenticator app" : "Enter your code"}
      </h1>
      {setup ? (
        <>
          <p className="muted">
            Scan this with Google Authenticator, 1Password or a similar app, then type the six-digit code it
            shows.
          </p>
          <img
            className="qr"
            src={setup.qr}
            alt="QR code for your authenticator app"
            width={180}
            height={180}
          />
          <p className="fine">
            Can't scan? Enter this key instead: <code>{setup.secret}</code>
          </p>
        </>
      ) : (
        <p className="muted">
          {compact
            ? "This step needs a fresh code from your authenticator app."
            : "Staff pages need a code from your authenticator app."}
        </p>
      )}
      <label>
        Six-digit code
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
        />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" disabled={busy || code.length !== 6 || !factor}>
          Confirm
        </button>
        {onCancel && (
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
  return compact ? body : <Frame>{body}</Frame>;
}
