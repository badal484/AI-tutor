import { useState } from "react";
import type { Dispute } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, Show, Status, useAsync, when } from "../ui.js";

type Filter = "open" | "all";

/** Learners' challenges to a score or a correction. Upholding a score dispute rescores the lesson. */
export function Disputes() {
  const { api } = useStaff();
  const [filter, setFilter] = useState<Filter>("open");
  const a = useAsync(() => api.disputes(filter), [api, filter]);
  return (
    <>
      <Head title="Disputes" sub="When a learner says a score or a correction is wrong.">
        <div className="segmented" role="radiogroup" aria-label="Which disputes">
          {(["open", "all"] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={filter === f}
              onClick={() => setFilter(f)}
            >
              {f === "open" ? "Open" : "All"}
            </button>
          ))}
        </div>
      </Head>
      <Show a={a}>
        {({ disputes }) =>
          disputes.length ? (
            <div className="stack">
              {disputes.map((d) => (
                <DisputeCard key={d.id} d={d} onDone={a.reload} />
              ))}
            </div>
          ) : (
            <Empty>{filter === "open" ? "No open disputes." : "No disputes yet."}</Empty>
          )
        }
      </Show>
    </>
  );
}

function DisputeCard({ d, onDone }: { d: Dispute; onDone: () => void }) {
  const { api } = useStaff();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolve = async (status: "upheld" | "rejected") => {
    setBusy(true);
    setError(null);
    try {
      await api.resolveDispute(d.id, { status, note: note.trim() });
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
          {d.kind.replace(/_/g, " ")} · {d.email ?? d.user_id} · {when(d.created_at)}
        </span>
        <Status value={d.status} />
      </div>
      {d.question_text && <h2 className="question">{d.question_text}</h2>}
      {d.turn_text && <blockquote className="transcript">{d.turn_text}</blockquote>}
      <p>
        <strong>Why: </strong>
        {d.reason.replace(/_/g, " ")}
        {d.note ? ` · “${d.note}”` : ""}
      </p>
      {d.status === "open" ? (
        <>
          <label>
            Your note to the learner (required)
            <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Alert error={error} />
          <div className="actions">
            <button
              type="button"
              disabled={busy || note.trim().length < 3}
              onClick={() => void resolve("upheld")}
            >
              Uphold
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || note.trim().length < 3}
              onClick={() => void resolve("rejected")}
            >
              Reject
            </button>
          </div>
        </>
      ) : (
        d.resolution && <p className="muted">{d.resolution}</p>
      )}
    </article>
  );
}
