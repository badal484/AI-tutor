import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RETENTIONS, retentionKey, type LearningSettings, type MemoryView } from "@ai-tutor/core";
import { Icon } from "../icons.js";
import { formatDate, Show, useApi, useAsync } from "../state.js";
import { Bar, PageHead } from "../ui.js";

const STATUS_TONE = { open: "accent", practising: "warning", fixed: "success" } as const;

export function Memory() {
  const { t } = useTranslation();
  const api = useApi();
  const m = useAsync(() => api.memory(), []);
  return (
    <>
      <PageHead title={t("memory.title")} sub={t("memory.intro")} />
      <Show a={m}>{(d) => <MemoryBody view={d} reload={m.reload} />}</Show>
    </>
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
      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <h2>{t("memory.facts")}</h2>
            <span className="tile">
              <Icon name="user" size={20} />
            </span>
          </div>
          {view.facts.length === 0 && <p className="muted">{t("memory.noFacts")}</p>}
          <ul className="stack tight plain">
            {view.facts.map((f) => (
              <li key={f.id} className="fact">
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
                    <span className="grow">{f.text}</span>
                    <span className="row nowrap">
                      <button
                        type="button"
                        className="chip"
                        onClick={() => {
                          setEditing(f.id);
                          setDraft(f.text);
                        }}
                      >
                        <Icon name="edit" size={14} />
                        {t("memory.edit")}
                      </button>
                      <button
                        type="button"
                        className="chip"
                        onClick={() => void act(() => api.deleteFact(f.id))}
                      >
                        <Icon name="trash" size={14} />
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
          <div className="card-head">
            <h2>{t("memory.mistakes")}</h2>
            <span className="tile accent">
              <Icon name="target" size={20} />
            </span>
          </div>
          {view.mistakes.length === 0 && <p className="muted">{t("memory.noMistakes")}</p>}
          <ul className="rows">
            {view.mistakes.map((m) => (
              <li key={m.key} className="mistake">
                <div className="spread">
                  <strong>{m.description}</strong>
                  <span className={`pill ${STATUS_TONE[m.status]}`}>{t(`memory.status.${m.status}`)}</span>
                </div>
                {m.example && (
                  <p className="example">
                    <s>{m.example.said}</s>
                    <Icon name="arrowRight" size={14} />
                    <span>{m.example.better}</span>
                  </p>
                )}
                {m.next_review_at && m.status !== "fixed" && (
                  <p className="muted small">
                    <Icon name="calendar" size={14} />{" "}
                    {t("memory.nextReview", { date: formatDate(m.next_review_at) })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
      {view.skills.length > 0 && (
        <section className="card">
          <h2>{t("memory.skills")}</h2>
          <ul className="grid-3 plain">
            {view.skills.map((s) => (
              <li key={s.skill} className="skill">
                <div className="spread">
                  <strong>{s.label}</strong>
                  <span className="muted small">
                    {t("memory.mastery", { percent: Math.round(s.mastery * 100) })}
                  </span>
                </div>
                <Bar value={s.mastery} max={1} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="card">
        <h2>{t("memory.settings")}</h2>
        {view.settings.level && (
          <p>
            <span className="pill brand">{t("memory.level", { level: view.settings.level })}</span>
          </p>
        )}
        <div className="grid-2">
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
                  {t(retentionKey(r))}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="switch">
          {t("memory.rememberFacts")}
          <input
            type="checkbox"
            checked={settings.remember_facts}
            onChange={(e) => void change({ remember_facts: e.target.checked })}
          />
        </label>
        {saved && (
          <p className="saved">
            <Icon name="check" size={16} /> {t("memory.saved")}
          </p>
        )}
      </section>
    </>
  );
}
