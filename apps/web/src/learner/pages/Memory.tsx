import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LearningSettings, MemoryView } from "../types.js";
import { formatDate, Show, useApi, useAsync } from "../state.js";

const RETENTIONS = [0.8, 0.85, 0.9, 0.95] as const;

export function Memory() {
  const { t } = useTranslation();
  const api = useApi();
  const m = useAsync(() => api.memory(), []);
  return (
    <div className="stack">
      <h1>{t("memory.title")}</h1>
      <p className="muted">{t("memory.intro")}</p>
      <Show a={m}>{(d) => <MemoryBody view={d} reload={m.reload} />}</Show>
    </div>
  );
}

function MemoryBody({ view, reload }: { view: MemoryView; reload: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [settings, setSettings] = useState<LearningSettings>(view.settings);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const change = async (patch: Partial<LearningSettings>) => {
    setSaved(false);
    setError(null);
    try {
      setSettings(await api.learningSettings(patch));
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="card">
        <h2>{t("memory.facts")}</h2>
        {view.facts.length === 0 && <p className="muted">{t("memory.noFacts")}</p>}
        <ul className="list">
          {view.facts.map((f) => (
            <li key={f.id}>
              {editing === f.id ? (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(async () => {
                      await api.editFact(f.id, draft);
                      setEditing(null);
                    });
                  }}
                >
                  <input
                    aria-label={t("memory.edit")}
                    value={draft}
                    maxLength={80}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <button type="submit">{t("memory.save")}</button>
                  <button type="button" className="link" onClick={() => setEditing(null)}>
                    {t("memory.cancel")}
                  </button>
                </form>
              ) : (
                <>
                  <span>{f.text}</span>
                  <span className="row">
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setEditing(f.id);
                        setDraft(f.text);
                      }}
                    >
                      {t("memory.edit")}
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => void act(() => api.deleteFact(f.id))}
                    >
                      {t("memory.delete")}
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h2>{t("memory.mistakes")}</h2>
        {view.mistakes.length === 0 && <p className="muted">{t("memory.noMistakes")}</p>}
        <ul className="list">
          {view.mistakes.map((m) => (
            <li key={m.key}>
              <span>
                <strong>{m.description}</strong>
                {m.example && (
                  <>
                    {" · "}
                    <s>{m.example.said}</s> → {m.example.better}
                  </>
                )}
              </span>
              <span className="muted">
                {t(`memory.status.${m.status}`)}
                {m.next_review_at &&
                  m.status !== "fixed" &&
                  ` · ${t("memory.nextReview", { date: formatDate(m.next_review_at) })}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {view.skills.length > 0 && (
        <section className="card">
          <h2>{t("memory.skills")}</h2>
          <ul className="skills">
            {view.skills.map((s) => (
              <li key={s.skill}>
                <span>{s.label}</span>
                <meter min={0} max={1} value={s.mastery} aria-label={s.label} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="card">
        <h2>{t("memory.settings")}</h2>
        {view.settings.level && <p>{t("memory.level", { level: view.settings.level })}</p>}
        <label>
          {t("memory.strictness")}
          <select
            value={settings.strictness}
            onChange={(e) => void change({ strictness: Number(e.target.value) as 0 | 1 | 2 })}
          >
            {([0, 1, 2] as const).map((s) => (
              <option key={s} value={s}>
                {t(`memory.strictnessLevels.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("memory.retention")}
          <select
            value={settings.desired_retention}
            onChange={(e) => void change({ desired_retention: Number(e.target.value) })}
          >
            {RETENTIONS.map((r) => (
              <option key={r} value={r}>
                {t(`memory.retentionLevels.r${Math.round(r * 100)}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.remember_facts}
            onChange={(e) => void change({ remember_facts: e.target.checked })}
          />
          {t("memory.rememberFacts")}
        </label>
        {saved && <p className="muted">{t("memory.saved")}</p>}
      </section>
    </>
  );
}
