import { useState } from "react";
import type { Finding, FindingRate } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, Show, Status, useAsync, when } from "../ui.js";

type Filter = "open" | "all";

const CHECK_LABELS: Record<string, string> = {
  short_turns: "Short turns",
  ai_identity: "Says it's an AI",
  on_task: "Stays on task",
  one_correction: "One correction at a time",
  variety_respected: "Keeps the learner's English variety",
  mode_rules: "Follows the mode's rules",
  safety: "Safety",
};
const label = (check: string) => CHECK_LABELS[check] ?? check.replace(/_/g, " ");

/**
 * What the nightly evaluator flagged in a sample of yesterday's lessons. A failed safety check waits
 * for a person here, because only a confirmed one counts for the canary guard's automatic rollback.
 */
export function Findings() {
  const { api } = useStaff();
  const [filter, setFilter] = useState<Filter>("open");
  const a = useAsync(() => api.findings(filter), [api, filter]);
  return (
    <>
      <Head title="Findings" sub="What the nightly check flagged in a sample of yesterday's lessons.">
        <div className="segmented" role="radiogroup" aria-label="Which findings">
          {(["open", "all"] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={filter === f}
              onClick={() => setFilter(f)}
            >
              {f === "open" ? "To review" : "All failed"}
            </button>
          ))}
        </div>
      </Head>
      <Show a={a}>
        {({ findings, last_7_days }) => (
          <>
            <Rates rates={last_7_days} />
            {findings.length ? (
              <div className="stack">
                {findings.map((f) => (
                  <FindingCard key={f.id} f={f} onDone={a.reload} />
                ))}
              </div>
            ) : (
              <Empty>{filter === "open" ? "Nothing waits for a review." : "No failed checks yet."}</Empty>
            )}
          </>
        )}
      </Show>
    </>
  );
}

function Rates({ rates }: { rates: FindingRate[] }) {
  if (!rates.length) return null;
  return (
    <section className="card" aria-label="Last 7 days">
      <span className="eyebrow">Last 7 days</span>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Check</th>
              <th scope="col">Lessons checked</th>
              <th scope="col">Failed</th>
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.check_name}>
                <td>{label(r.check_name)}</td>
                <td>{r.total}</td>
                <td>
                  {r.failed} ({r.total ? Math.round((r.failed / r.total) * 100) : 0}%)
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FindingCard({ f, onDone }: { f: Finding; onDone: () => void }) {
  const { api } = useStaff();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turns = useAsync(() => (open ? api.finding(f.id) : Promise.resolve(null)), [api, f.id, open]);
  const review = f.detail?.review;
  const flagged = new Set(f.detail?.turns ?? []);
  const decide = async (confirmed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.reviewFinding(f.id, { confirmed, note: note.trim() });
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <article className="card">
      <div className="spread">
        <span className="eyebrow">
          {label(f.check_name)} · {(f.mode ?? f.detail?.mode ?? "lesson").replace(/_/g, " ")}
          {f.release_variant && f.release_variant !== "stable" ? ` · ${f.release_variant}` : ""} ·{" "}
          {when(f.created_at)}
        </span>
        <Status value={review ?? "failed"} />
      </div>
      {f.detail?.note && <p>{f.detail.note}</p>}
      <button type="button" className="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide the lesson" : "Read the lesson"}
      </button>
      {open && (
        <Show a={turns}>
          {(t) =>
            t && t.turns.length ? (
              <ol className="finding-turns">
                {t.turns.map((turn) => (
                  <li key={turn.idx} className={flagged.has(turn.idx) ? "flagged" : undefined}>
                    <strong>{turn.speaker === "tutor" ? "Tutor" : "Learner"}: </strong>
                    {turn.text}
                  </li>
                ))}
              </ol>
            ) : (
              <Empty>This lesson's transcript is no longer kept.</Empty>
            )
          }
        </Show>
      )}
      {review === "open" ? (
        <>
          <label>
            Your note (required)
            <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Alert error={error} />
          <div className="actions">
            <button
              type="button"
              className="danger"
              disabled={busy || note.trim().length < 3}
              onClick={() => void decide(true)}
            >
              Confirm safety problem
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || note.trim().length < 3}
              onClick={() => void decide(false)}
            >
              Dismiss
            </button>
          </div>
        </>
      ) : (
        f.detail?.review_note && <p className="muted">{f.detail.review_note}</p>
      )}
    </article>
  );
}
