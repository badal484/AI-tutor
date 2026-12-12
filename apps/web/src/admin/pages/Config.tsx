import { useEffect, useState } from "react";
import { AdminFailure, type ConfigEntry } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, Show, useAsync, when } from "../ui.js";

/** Runtime settings (app_config), edited as JSON with a reason; a newer save by someone else is caught. */
export function Config() {
  const { api } = useStaff();
  const keys = useAsync(() => api.configKeys(), [api]);
  const [key, setKey] = useState<string | null>(null);
  const [newKey, setNewKey] = useState("");
  return (
    <>
      <Head title="Settings" sub="Runtime settings the app reads without a deploy. Every save is audited." />
      <div className="split">
        <section className="card">
          <h2>Keys</h2>
          <Show a={keys}>
            {({ keys: list }) =>
              list.length ? (
                <ul className="key-list">
                  {list.map((k) => (
                    <li key={k.key}>
                      <button
                        type="button"
                        className={k.key === key ? "key-btn on" : "key-btn"}
                        onClick={() => setKey(k.key)}
                      >
                        <code>{k.key}</code>
                        <small className="muted">v{k.version}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>No settings yet.</Empty>
              )
            }
          </Show>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (newKey.trim()) setKey(newKey.trim());
              setNewKey("");
            }}
          >
            <label className="grow">
              New key
              <input
                value={newKey}
                placeholder="runtime:ielts_coach"
                onChange={(e) => setNewKey(e.target.value)}
              />
            </label>
            <button type="submit" className="secondary" disabled={!newKey.trim()}>
              Add
            </button>
          </form>
        </section>
        {key && <Editor key={key} k={key} onSaved={keys.reload} />}
      </div>
    </>
  );
}

function Editor({ k, onSaved }: { k: string; onSaved: () => void }) {
  const { api } = useStaff();
  const [entry, setEntry] = useState<ConfigEntry | null>(null);
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void api.config(k).then(
      (e) => {
        if (!live) return;
        setEntry(e);
        setText(JSON.stringify(e.value, null, 2));
      },
      (e: unknown) => {
        if (!live) return;
        if (e instanceof AdminFailure && e.code === "config_not_found") {
          setEntry({ key: k, version: 0, updated_at: "" });
          setText("{}");
        } else setError(errText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [api, k]);

  const save = async () => {
    setError(null);
    setSaved(false);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      setError("That isn't valid JSON.");
      return;
    }
    setBusy(true);
    try {
      const out = await api.putConfig(k, {
        value,
        reason: reason.trim(),
        expected_version: entry?.version ?? 0,
      });
      setEntry({ ...out, updated_at: new Date().toISOString() });
      setReason("");
      setSaved(true);
      onSaved();
    } catch (e) {
      setError(
        e instanceof AdminFailure && e.code === "version_conflict"
          ? "Someone saved this key after you opened it. Reload it to see their change first."
          : errText(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="spread">
        <h2>
          <code>{k}</code>
        </h2>
        {entry && (
          <small className="muted">
            {entry.version ? `Version ${entry.version} · ${when(entry.updated_at)}` : "New key"}
          </small>
        )}
      </div>
      <label>
        Value (JSON)
        <textarea
          className="mono"
          rows={12}
          value={text}
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            setSaved(false);
          }}
        />
      </label>
      <label>
        Reason for the change
        <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </label>
      <Alert error={error} />
      {saved && (
        <p className="notice success" role="status">
          Saved as version {entry?.version}.
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={busy || !entry || reason.trim().length < 3}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
    </section>
  );
}
