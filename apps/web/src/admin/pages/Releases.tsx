import { useState, type FormEvent } from "react";
import type { Release, ReleaseKind } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, Show, Status, useAsync, when } from "../ui.js";

const LIVE = new Set(["approved", "shadow", "canary", "promoted"]);

/**
 * Prompt, setting, calibration and policy releases. A new release goes to the offline eval gate first;
 * it can be approved only once the gate passed, and approving needs a fresh authenticator code. A live
 * release can be rolled back; the hourly canary guard (or, for a calibration, the shadow guard after its
 * 7 days in shadow) also rolls back or promotes on its own.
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
              {releases.map((r) =>
                r.status === "draft" ? (
                  <DraftCard key={r.id} r={r} onDone={a.reload} />
                ) : (
                  <ReleaseCard key={r.id} r={r} onDone={a.reload} />
                ),
              )}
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
  const failedChecks = (r.gate_results?.checks ?? []).filter((c) => !c.passed);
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
          {gate
            ? "Eval gate passed"
            : gate === false
              ? "Eval gate failed"
              : r.status === "gating"
                ? "Eval gate running"
                : "No eval result"}
        </span>
        {r.kind === "calibration" ? (
          <span className="muted">Shadow for 7 days: learners see only stable scores</span>
        ) : (
          r.canary_pct !== null && <span className="muted">Canary {r.canary_pct}%</span>
        )}
        {r.approved_at && <span className="muted">Approved {when(r.approved_at)}</span>}
      </p>
      {(failedChecks.length > 0 || r.gate_results?.error) && (
        <ul className="small gate-checks">
          {r.gate_results?.error && <li>{r.gate_results.error}</li>}
          {failedChecks.map((c) => (
            <li key={c.name}>
              {c.name.replace(/_/g, " ")}: {c.detail}
            </li>
          ))}
        </ul>
      )}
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

const MODE_WORDS: Record<string, string> = {
  ielts_mock: "IELTS mock test",
  ielts_coach: "IELTS coaching",
  interview: "interview practice",
  everyday: "everyday conversation",
  placement: "placement check",
};

/**
 * A draft from the weekly propose_changes job: a problem seen in last week's lessons and a suggested
 * edit. A person writes the new version (a prompt version they made, or the policy as JSON) and sends
 * it to the eval gate, or dismisses the draft.
 */
function DraftCard({ r, onDone }: { r: Release; onDone: () => void }) {
  const { api } = useStaff();
  const p = r.proposal;
  const prompt = r.kind === "prompt";
  const [version, setVersion] = useState(prompt ? "" : r.from_version);
  const [canary, setCanary] = useState(String(r.canary_pct ?? 10));
  const [reason, setReason] = useState("");
  const [dismissing, setDismissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const changed = version.trim() && version.trim() !== r.from_version;
  return (
    <article className="card draft">
      <div className="spread">
        <span className="eyebrow">
          Draft from last week&apos;s lessons · {r.target} · {when(r.created_at)}
        </span>
        <Status value={r.status} />
      </div>
      <h2>
        {p ? `${MODE_WORDS[p.mode] ?? p.mode}: ${p.problem}` : r.target}
        {p && <span className="muted small"> · {p.count} times</span>}
      </h2>
      <p>{r.rationale}</p>
      {p?.draft ? (
        <>
          <p className="small muted">Suggested {prompt ? "prompt edit" : "policy change"}</p>
          <pre className="draft-change">{p.draft.change}</pre>
          {p.draft.expected_effect && <p className="small">{p.draft.expected_effect}</p>}
        </>
      ) : (
        <p className="small muted">No suggested edit: the drafting model isn&apos;t set up.</p>
      )}
      {p && p.examples.length > 0 && (
        <details className="small">
          <summary>Examples ({p.examples.length})</summary>
          <ul className="examples">
            {p.examples.map((e, i) => (
              <li key={i}>
                {e.learner && <p>Learner: {e.learner}</p>}
                {e.tutor.map((t, j) => (
                  <p key={j}>Tutor: {t}</p>
                ))}
                {e.note && <p className="muted">{e.note}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="form-grid">
        <label>
          {prompt ? `New prompt version (now ${r.from_version})` : "New policy (JSON)"}
          <input
            value={version}
            inputMode={prompt ? "numeric" : undefined}
            placeholder={prompt ? String(Number(r.from_version) + 1 || "") : undefined}
            onChange={(e) => setVersion(e.target.value)}
          />
        </label>
        <label>
          Canary share (%)
          <input type="number" min={0} max={100} value={canary} onChange={(e) => setCanary(e.target.value)} />
        </label>
      </div>
      <p className="small muted">
        {prompt
          ? "Make the new version in the prompt store first, then enter its number here. The eval gate runs next, then approval and a canary."
          : "Edit the policy above. The eval gate runs next, then approval and a canary."}
      </p>
      <Alert error={error} />
      {dismissing ? (
        <div className="inline-form">
          <label className="grow">
            Why dismiss it?
            <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="actions">
            <button
              type="button"
              className="danger"
              disabled={busy || reason.trim().length < 3}
              onClick={() => void run(() => api.dismissDraft(r.id, reason.trim()))}
            >
              Dismiss draft
            </button>
            <button type="button" className="ghost" onClick={() => setDismissing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="actions">
          <button
            type="button"
            disabled={busy || !changed}
            onClick={() =>
              void run(() =>
                api.submitDraft(r.id, { to_version: version.trim(), canary_pct: Number(canary) }),
              )
            }
          >
            Send to eval gate
          </button>
          <button type="button" className="ghost" onClick={() => setDismissing(true)}>
            Dismiss
          </button>
        </div>
      )}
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
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.proposeRelease({
        kind: f.kind,
        target: f.target.trim(),
        from_version: f.from_version.trim(),
        to_version: f.to_version.trim(),
        rationale: f.rationale.trim(),
        ...(calibration ? {} : { canary_pct: Number(f.canary) }),
      });
      onDone();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };
  const calibration = f.kind === "calibration";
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
          <input value={f.target} placeholder="prompt:everyday_chat" onChange={set("target")} />
        </label>
        <label>
          From version
          <input value={f.from_version} onChange={set("from_version")} />
        </label>
        <label>
          To version
          <input
            value={f.to_version}
            placeholder={
              calibration
                ? "cal_fc_ab12,cal_lr_cd34"
                : f.kind === "prompt"
                  ? "2"
                  : '{"explicit_min_severity":2}'
            }
            onChange={set("to_version")}
          />
        </label>
        {!calibration && (
          <label>
            Canary share (%)
            <input type="number" min={0} max={100} value={f.canary} onChange={set("canary")} />
          </label>
        )}
      </div>
      <label>
        Why
        <textarea rows={3} maxLength={2000} value={f.rationale} onChange={set("rationale")} />
      </label>
      <p className="small muted">
        {calibration
          ? "For a calibration, the new version is the model ids that npm run calibrate prints. The locked scoring set is the gate; once approved it scores every answer in shadow for 7 days, and learners see stable scores until it is promoted."
          : "The offline eval gate runs on its own once you propose: replayed answers and test personas for a prompt, setting or policy."}
      </p>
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
