import { useState } from "react";
import { useStaff } from "../AdminApp.js";
import { Empty, Head, Show, useAsync, when } from "../ui.js";

/** Every staff change, newest first, with who did it, why, and the before and after. */
export function Audit() {
  const { api } = useStaff();
  const [target, setTarget] = useState("");
  const [query, setQuery] = useState<string | undefined>(undefined);
  const a = useAsync(() => api.audit(query), [api, query]);
  return (
    <>
      <Head title="Audit log" sub="The last 100 staff changes." />
      <form
        className="search-bar"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(target.trim() || undefined);
        }}
      >
        <input
          aria-label="Filter by target"
          placeholder="user:… or config:runtime:ielts_coach"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <button type="submit" className="secondary">
          Filter
        </button>
      </form>
      <Show a={a}>
        {({ entries }) =>
          entries.length ? (
            <ul className="list card">
              {entries.map((e) => (
                <li key={e.id} className="audit-row">
                  <div className="spread">
                    <strong>{e.action}</strong>
                    <small className="muted">{when(e.created_at)}</small>
                  </div>
                  <small className="muted">
                    {e.actor_email ?? e.actor ?? "system"}
                    {e.actor_role ? ` (${e.actor_role})` : ""} · <code>{e.target}</code>
                  </small>
                  {e.reason && <p className="small">{e.reason}</p>}
                  {(e.before !== null || e.after !== null) && (
                    <details>
                      <summary>Before and after</summary>
                      <pre className="mono">
                        {JSON.stringify({ before: e.before, after: e.after }, null, 2)}
                      </pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Nothing logged{query ? ` for ${query}` : ""}.</Empty>
          )
        }
      </Show>
    </>
  );
}
