import { useState } from "react";
import { planLabel } from "@ai-tutor/core";
import { useStaff } from "../AdminApp.js";
import { Empty, Head, Show, useAsync, usd } from "../ui.js";

const DAY = 86_400_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What the voice, speech and model providers cost, and learners whose use costs more than half their plan. */
export function Costs() {
  const { api } = useStaff();
  const [from, setFrom] = useState(day(Date.now() - 30 * DAY));
  const [to, setTo] = useState(day(Date.now() + DAY));
  const [group, setGroup] = useState<"provider" | "day" | "kind">("provider");
  const a = useAsync(() => api.costs({ from, to, group }), [api, from, to, group]);
  return (
    <>
      <Head title="Costs" sub="Provider spend from the usage ledger, in US dollars." />
      <div className="filters">
        <label>
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          Group by
          <select value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>
            <option value="provider">Provider</option>
            <option value="day">Day</option>
            <option value="kind">Kind of use</option>
          </select>
        </label>
      </div>
      <Show a={a}>
        {(c) => (
          <>
            <div className="stat-row">
              <div className="card stat-box">
                <span className="eyebrow">Total</span>
                <strong>{usd(c.total_usd)}</strong>
              </div>
              <div className="card stat-box">
                <span className="eyebrow">Over budget</span>
                <strong>{c.alerts.length}</strong>
                <small className="muted">learners above half their plan's price</small>
              </div>
            </div>
            <section className="card">
              <h2>By {group === "kind" ? "kind of use" : group}</h2>
              {c.rows.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{group === "kind" ? "Kind" : group === "day" ? "Day" : "Provider"}</th>
                        <th className="num">Quantity</th>
                        <th className="num">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.rows.map((r, i) => (
                        <tr key={i}>
                          <td>{String(r[group] ?? "—").slice(0, 10)}</td>
                          <td className="num">{Number(r.quantity).toLocaleString()}</td>
                          <td className="num">{usd(Number(r.cost_usd))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty>No use in these dates.</Empty>
              )}
            </section>
            {c.alerts.length > 0 && (
              <section className="card">
                <h2>Over budget this month</h2>
                <ul className="mini-list">
                  {c.alerts.map((u) => (
                    <li key={u.user_id}>
                      <span className="grow">
                        {u.email ?? u.user_id} · {planLabel(u.plan_code)}
                      </span>
                      <strong>{usd(u.cost_usd)}</strong>
                      <small className="muted">limit {usd(u.threshold_usd)}</small>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </Show>
    </>
  );
}
