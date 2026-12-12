import { useEffect, useState, type FormEvent } from "react";
import type { GradingItem } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, Show, useAsync } from "../ui.js";

const BANDS = Array.from({ length: 19 }, (_, i) => i / 2);
const CRITERIA = [
  ["fc", "Fluency and coherence"],
  ["lr", "Vocabulary"],
  ["gra", "Grammar"],
  ["p", "Pronunciation"],
] as const;
type Crit = (typeof CRITERIA)[number][0];

/**
 * Blind grading: one answer at a time, with no AI score shown, so the human bands stay independent.
 * Saving moves straight on to the next answer.
 */
export function Grading() {
  const { api } = useStaff();
  const a = useAsync(() => api.nextGrading(), [api]);
  return (
    <>
      <Head title="Grading" sub="Score each answer on the four IELTS criteria. The AI's score is hidden." />
      <Show a={a}>
        {(r) =>
          r.item ? (
            <GradeForm key={r.item.id} item={r.item} remaining={r.remaining ?? 0} next={a.reload} />
          ) : (
            <Empty>Nothing left to grade. Thank you.</Empty>
          )
        }
      </Show>
    </>
  );
}

function GradeForm({ item, remaining, next }: { item: GradingItem; remaining: number; next: () => void }) {
  const { api } = useStaff();
  const [bands, setBands] = useState<Partial<Record<Crit, number>>>({});
  const [note, setNote] = useState("");
  const [audio, setAudio] = useState<string | null>(item.audio_url);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!item.has_audio || item.audio_url) return;
    let url: string | null = null;
    void api.gradingAudio(item.id).then(
      (u) => setAudio((url = u)),
      (e: Error) => setError(e.message),
    );
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, item]);

  const complete = CRITERIA.every(([k]) => bands[k] !== undefined);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!complete) return;
    setBusy(true);
    setError(null);
    try {
      await api.grade(item.id, {
        fc: bands.fc!,
        lr: bands.lr!,
        gra: bands.gra!,
        p: bands.p!,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      next();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };

  return (
    <form className="card grade" onSubmit={(e) => void submit(e)}>
      <div className="spread">
        <span className="eyebrow">
          {item.part ? `Part ${item.part}` : item.kind} · {remaining} left
        </span>
      </div>
      {item.question && <h2 className="question">{item.question}</h2>}
      {audio ? (
        <audio controls src={audio} className="block" aria-label="The learner's answer" />
      ) : item.has_audio ? (
        <p className="muted">Loading the recording…</p>
      ) : null}
      {item.transcript && <blockquote className="transcript">{item.transcript}</blockquote>}
      <div className="band-grid">
        {CRITERIA.map(([k, label]) => (
          <fieldset key={k} className="band-pick">
            <legend>{label}</legend>
            <div className="band-chips" role="radiogroup" aria-label={label}>
              {BANDS.map((b) => (
                <button
                  key={b}
                  type="button"
                  role="radio"
                  aria-checked={bands[k] === b}
                  className="chip"
                  onClick={() => setBands((s) => ({ ...s, [k]: b }))}
                >
                  {b.toFixed(1)}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <label>
        Note (optional)
        <textarea value={note} maxLength={1000} rows={2} onChange={(e) => setNote(e.target.value)} />
      </label>
      <Alert error={error} />
      <div className="actions">
        <button type="submit" disabled={busy || !complete}>
          Save and next
        </button>
      </div>
    </form>
  );
}
