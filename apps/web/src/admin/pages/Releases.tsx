import { useState, type FormEvent } from "react";
import type { Release, ReleaseKind } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, Show, Status, useAsync, when } from "../ui.js";

const LIVE = new Set(["approved", "shadow", "canary", "promoted"]);

/**
 * Prompt, setting, calibration and policy releases. A release can be approved only after the eval gate
 * passed, and approving needs a fresh authenticator code; a live release can be rolled back.
 */
export function Releases() {
  const { api } = useStaff();
  const a = useAsync(() => api.releases(), [api]);
  const [proposing, setProposing] = useState(false);
  return (
    <>
      <Head
        title="Releases"
        sub="Changes to prompts, settings and scoring go out here, behind the eval gate."
      >
        {!proposing && (
          <button type="button" onClick={() => setProposing(true)}>
            Propose a release
          </button>
        )}
      </Head>
      {proposing && (
        <Propose
          onDone={() => {
            setProposing(false);
            a.reload();
          }}
          onCancel={() => setProposing(false)}
        />
      )}
      <Show a={a}>
        {({ releases }) =>
          releases.length ? (
            <div className="stack">
              {releases.map((r) => (
                <ReleaseCard key={r.id} r={r} onDone={a.reload} />
              ))}
            </div>
          ) : (
            <Empty>No releases yet.</Empty>
          )
        }
      </Show>
    </>
  );
}

function ReleaseCard({ r, onDone }: { r: Release; onDone: () => void }) {
  const { api, stepUp } = useStaff();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [rollingBack, setRollingBack] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      onDone();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const gate = r.gate_results?.passed;
  return (
    <article className="card">
      <div className="spread">
        <span className="eyebrow">
          {r.kind} · {r.target} · {when(r.created_at)}
        </span>
        <Status value={r.status} />
      </div>
      <h2>
        {r.from_version} → {r.to_version}
      </h2>
      <p>{r.rationale}</p>
      <p className="row small">
        <span className={`status ${gate ? "good" : gate === false ? "bad" : ""}`}>
          {gate ? "Eval gate passed" : gate === false ? "Eval gate failed" : "No eval result"}
        </span>
        {r.canary_pct !== null && <span className="muted">Canary {r.canary_pct}%</span>}
        {r.approved_at && <span className="muted">Approved {when(r.approved_at)}</span>}
      </p>
      <Alert error={error} />
      {r.status === "proposed" && (
        <div className="actions">
          <button
            type="button"
            className="accent"
            disabled={busy || !gate}
            onClick={() => void run(() => stepUp(() => api.approveRelease(r.id)))}
          >
            Approve and start
          </button>
        </div>
      )}
      {LIVE.has(r.status) &&
        (rollingBack ? (
          <div className="inline-form">
            <label className="grow">
              Why roll back?
              <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </label>
            <div className="actions">
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => void run(() => api.rollbackRelease(r.id, reason.trim() || undefined))}
              >
                Roll back now
              </button>
              <button type="button" className="ghost" onClick={() => setRollingBack(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="actions">
            <button type="button" className="danger-outline" onClick={() => setRollingBack(true)}>
              Roll back
            </button>
          </div>
        ))}
    </article>
  );
}

function Propose({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { api } = useStaff();
  const [f, setF] = useState({
    kind: "prompt" as ReleaseKind,
    target: "",
    from_version: "",
    to_version: "",
    rationale: "",
    canary: "10",
    gate: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    let gate: ({ passed: boolean } & Record<string, unknown>) | undefined;
    if (f.gate.trim()) {
      try {
        gate = JSON.parse(f.gate) as { passed: boolean };
      } catch {
        setError("The eval result isn't valid JSON. Paste the file the eval command wrote.");
        return;
      }
    }
    setBusy(true);
    try {
      await api.proposeRelease({
        kind: f.kind,
        target: f.target.trim(),
        from_version: f.from_version.trim(),
        to_version: f.to_version.trim(),
        rationale: f.rationale.trim(),
        canary_pct: Number(f.canary),
        ...(gate ? { gate_results: gate } : {}),
      });
      onDone();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };
  const ready =
    f.target.trim() && f.from_version.trim() && f.to_version.trim() && f.rationale.trim().length >= 3;
  return (
    <form className="card" onSubmit={(e) => void submit(e)}>
      <h2>Propose a release</h2>
      <div className="form-grid">
        <label>
          Kind
          <select value={f.kind} onChange={set("kind")}>
            <option value="prompt">Prompt</option>
            <option value="config">Setting</option>
            <option value="calibration">Calibration</option>
            <option value="policy">Policy</option>
          </select>
        </label>
        <label>
          Target
          <input value={f.target} placeholder="tutor:ielts_coach" onChange={set("target")} />
        </label>
        <label>
          From version
          <input value={f.from_version} onChange={set("from_version")} />
        </label>
        <label>
          To version
          <input value={f.to_version} onChange={set("to_version")} />
        </label>
        <label>
          Canary share (%)
          <input type="number" min={0} max={100} value={f.canary} onChange={set("canary")} />
        </label>
      </div>
      <label>
        Why
        <textarea rows={3} maxLength={2000} value={f.rationale} onChange={set("rationale")} />
      </label>
      <label>
        Eval result (JSON from the eval command, optional)
        <textarea
          rows={3}
          className="mono"
          value={f.gate}
          onChange={set("gate")}
          placeholder='{"passed": true}'
        />
      </label>
      <Alert error={error} />
      <div className="actions">
        <button type="submit" disabled={busy || !ready}>
          Propose
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
