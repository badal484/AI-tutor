import { useCallback, useEffect, useState } from "react";
import { ApiFailure, getAudio, getQueue, submitLabel, type BlindItem } from "../api.js";
import { useStoredState } from "../hooks.js";
import { HALF_BANDS } from "../lib.js";

const CRITERIA = [
  { key: "fc", label: "Fluency and coherence" },
  { key: "lr", label: "Lexical resource" },
  { key: "gra", label: "Grammatical range and accuracy" },
  { key: "pron", label: "Pronunciation" },
] as const;
type Key = (typeof CRITERIA)[number]["key"];
const EMPTY: Record<Key, string> = { fc: "", lr: "", gra: "", pron: "" };

/**
 * Blind grading for trainers. The queue shows only the question and the audio: no AI score, no other
 * trainer's grades, and no first language or accent group, so grades stay independent.
 */
export function GradePage() {
  const [token, setToken] = useStoredState("aitutor.graderToken");
  const [graderId, setGraderId] = useState<string | null>(null);
  const [queue, setQueue] = useState<BlindItem[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [bands, setBands] = useState(EMPTY);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const current = queue[0];

  const load = useCallback(async () => {
    if (!token) return;
    setError(null);
    try {
      const q = await getQueue(token);
      setGraderId(q.graderId);
      setQueue(q.items);
    } catch (e) {
      setGraderId(null);
      setQueue([]);
      setError(
        e instanceof ApiFailure && e.status === 401
          ? "That grader code isn't recognised."
          : (e as Error).message,
      );
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setAudioUrl(null);
    if (!current || !token) return;
    let local: string | null = null;
    getAudio(token, current.id)
      .then((a) => {
        if (a.local) local = a.url;
        setAudioUrl(a.url);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      if (local) URL.revokeObjectURL(local);
    };
  }, [current, token]);

  const complete = CRITERIA.every((c) => bands[c.key] !== "");

  async function save() {
    if (!current || !complete) return;
    setBusy(true);
    setError(null);
    try {
      await submitLabel(token, current.id, {
        fc: Number(bands.fc),
        lr: Number(bands.lr),
        gra: Number(bands.gra),
        pron: Number(bands.pron),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setBands(EMPTY);
      setNote("");
      setDone((d) => d + 1);
      setQueue((q) => q.slice(1));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Blind grading</h2>
      <label>
        Grader access code
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
      </label>
      {graderId && (
        <p>
          Grading as <strong>{graderId}</strong>. {queue.length} answer{queue.length === 1 ? "" : "s"} waiting
          {done ? `, ${done} graded this session` : ""}.
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {graderId && !current && <p>Nothing left to grade. Thank you.</p>}
      {current && (
        <div className="grade">
          <p className="meta">
            Part {current.part} · {Math.round(current.durationMs / 1000)} s
          </p>
          <p className="question">{current.question}</p>
          {audioUrl ? <audio controls src={audioUrl} /> : <p>Loading the recording…</p>}
          <p className="hint">
            Grade against the public band descriptors, as you would in a live test. Use half bands.
          </p>
          <div className="bands">
            {CRITERIA.map((c) => (
              <label key={c.key}>
                {c.label}
                <select
                  value={bands[c.key]}
                  onChange={(e) => setBands({ ...bands, [c.key]: e.target.value })}
                >
                  <option value="">–</option>
                  {HALF_BANDS.map((b) => (
                    <option key={b} value={b}>
                      {b.toFixed(1)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label>
            Note <small>(optional: anything unusual about the recording)</small>
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button disabled={!complete || busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save grades and play the next answer"}
          </button>
        </div>
      )}
    </section>
  );
}
