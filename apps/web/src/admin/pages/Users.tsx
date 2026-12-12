import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { minutes, planLabel } from "@ai-tutor/core";
import { AdminFailure, type Payment, type RefundReason, type UserDetail } from "../api.js";
import { useStaff } from "../AdminApp.js";
import { Alert, Empty, errText, Head, money, newKey, Show, Status, useAsync, usd, when } from "../ui.js";

/** Find a learner by email, name or id. */
export function Users() {
  const { api } = useStaff();
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const a = useAsync(() => (query ? api.searchUsers(query) : Promise.resolve({ users: [] })), [api, query]);
  const search = (e: FormEvent) => {
    e.preventDefault();
    setQuery(term.trim());
  };
  return (
    <>
      <Head title="Learners" sub="Look someone up by email, name or account id." />
      <form className="search-bar" role="search" onSubmit={search}>
        <input
          aria-label="Search learners"
          placeholder="asha@example.com"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <button type="submit" disabled={term.trim().length < 2}>
          Search
        </button>
      </form>
      {query && (
        <Show a={a}>
          {({ users }) =>
            users.length ? (
              <ul className="list card">
                {users.map((u) => (
                  <li key={u.id}>
                    <Link to={`/admin/users/${u.id}`} className="list-row">
                      <span className="grow">
                        <strong>{u.display_name ?? u.email ?? u.id}</strong>
                        <small className="muted">
                          {u.email}
                          {u.country ? ` · ${u.country}` : ""}
                          {u.role !== "student" ? ` · ${u.role}` : ""}
                        </small>
                      </span>
                      {u.deleted_at ? (
                        <Status value="deleted" />
                      ) : (
                        <span>{planLabel(u.plan_code ?? "free")}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No one matches “{query}”.</Empty>
            )
          }
        </Show>
      )}
    </>
  );
}

/** One learner: plan, minutes, payments with refunds, sessions, disputes, and extra minutes. */
export function UserPage() {
  const { id = "" } = useParams();
  const { api } = useStaff();
  const a = useAsync(() => api.user(id), [api, id]);
  return <Show a={a}>{(d) => <UserView d={d} reload={a.reload} />}</Show>;
}

function UserView({ d, reload }: { d: UserDetail; reload: () => void }) {
  const u = d.user;
  return (
    <>
      <Head title={u.display_name ?? u.email ?? "Learner"} sub={`${u.email ?? "No email"} · ${u.id}`}>
        <Link to="/admin/users" className="button ghost">
          Back to search
        </Link>
      </Head>
      <div className="stat-row">
        <div className="card stat-box">
          <span className="eyebrow">Plan</span>
          <strong>{planLabel(d.plan.code)}</strong>
          <Status value={d.plan.status} />
        </div>
        <div className="card stat-box">
          <span className="eyebrow">Minutes left</span>
          <strong>
            {minutes(d.minutes.remaining_seconds)} / {minutes(d.minutes.allowance_seconds)}
          </strong>
          <small className="muted">{minutes(d.minutes.used_seconds)} used</small>
        </div>
        <div className="card stat-box">
          <span className="eyebrow">Cost this month</span>
          <strong>{usd(d.cost_this_month_usd)}</strong>
          <small className="muted">{u.country ?? "No country"}</small>
        </div>
      </div>
      <GrantMinutes userId={u.id} onDone={reload} />
      <section className="card">
        <h2>Payments</h2>
        {d.payments.length ? (
          <div className="rows">
            {d.payments.map((p) => (
              <PaymentRow key={p.id} p={p} onDone={reload} />
            ))}
          </div>
        ) : (
          <Empty>No payments.</Empty>
        )}
      </section>
      {d.subscriptions.length > 0 && (
        <section className="card">
          <h2>Subscriptions</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Paid through</th>
                  <th>Status</th>
                  <th>Ends</th>
                </tr>
              </thead>
              <tbody>
                {d.subscriptions.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {planLabel(s.plan_code)}
                      {s.region_mismatch && <span className="status warn"> India price, other country</span>}
                    </td>
                    <td>{s.provider.replace("_", " ")}</td>
                    <td>
                      <Status value={s.status} />
                    </td>
                    <td>{when(s.cancel_at ?? s.period_end)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <div className="grid-2">
        <section className="card">
          <h2>Recent lessons</h2>
          {d.sessions.length ? (
            <ul className="mini-list">
              {d.sessions.map((s) => (
                <li key={s.id}>
                  <span className="grow">
                    {s.mode.replace(/_/g, " ")} · {minutes(s.billable_s)} min · {s.device}
                  </span>
                  <small className="muted">{when(s.created_at)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No lessons yet.</Empty>
          )}
        </section>
        <section className="card">
          <h2>Extra minutes given</h2>
          {d.grants.length ? (
            <ul className="mini-list">
              {d.grants.map((g, i) => (
                <li key={i}>
                  <span className="grow">
                    {minutes(g.quantity)} min · {g.reason}
                  </span>
                  <small className="muted">{when(g.at)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>None.</Empty>
          )}
        </section>
      </div>
    </>
  );
}

function GrantMinutes({ userId, onDone }: { userId: string; onDone: () => void }) {
  const { api } = useStaff();
  const [mins, setMins] = useState("10");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await api.grantMinutes(userId, Number(mins), reason.trim(), newKey());
      setDone(`Added ${minutes(r.granted_seconds)} minutes. They now have ${minutes(r.remaining_seconds)}.`);
      setReason("");
      onDone();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <h2>Give extra minutes</h2>
      <form className="inline-form" onSubmit={(e) => void submit(e)}>
        <label>
          Minutes
          <input type="number" min={1} max={600} value={mins} onChange={(e) => setMins(e.target.value)} />
        </label>
        <label className="grow">
          Reason (saved in the audit log)
          <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </label>
        <button type="submit" disabled={busy || reason.trim().length < 3 || !Number(mins)}>
          Add minutes
        </button>
      </form>
      <Alert error={error} />
      {done && (
        <p className="notice success" role="status">
          {done}
        </p>
      )}
    </section>
  );
}

const REASONS: [RefundReason, string][] = [
  ["requested_by_customer", "Learner asked"],
  ["service_issue", "Something went wrong on our side"],
  ["duplicate", "Charged twice"],
  ["fraudulent", "Fraud"],
  ["other", "Other"],
];

function PaymentRow({ p, onDone }: { p: Payment; onDone: () => void }) {
  const { api } = useStaff();
  const [open, setOpen] = useState(false);
  const left = p.amount_minor - p.refunded_minor;
  const [amount, setAmount] = useState(String(left / 100));
  const [reason, setReason] = useState<RefundReason>("requested_by_customer");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const canRefund = p.provider === "stripe" && left > 0 && p.status === "succeeded";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const minor = Math.round(Number(amount) * 100);
      const r = await api.refund(
        {
          payment_id: p.id,
          ...(minor !== left ? { amount_minor: minor } : {}),
          reason_code: reason,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        newKey(),
      );
      setDone(`Refund of ${money(r.amount_minor, r.currency)} is ${r.status}.`);
      setOpen(false);
      onDone();
    } catch (err) {
      setError(
        err instanceof AdminFailure && err.code === "refund_needs_admin"
          ? `Support can refund up to ${money(Number(err.details.limit_minor), String(err.details.currency ?? p.currency))}. Ask an admin for more.`
          : errText(err),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="row-block">
      <div className="spread">
        <span>
          <strong>{money(p.amount_minor, p.currency)}</strong>{" "}
          <span className="muted">
            {p.provider.replace("_", " ")} · {when(p.created_at)}
          </span>
          {p.refunded_minor > 0 && (
            <span className="muted"> · {money(p.refunded_minor, p.currency)} refunded</span>
          )}
        </span>
        <span className="row">
          <Status value={p.status} />
          {canRefund && !open && (
            <button type="button" className="secondary sm" onClick={() => setOpen(true)}>
              Refund
            </button>
          )}
        </span>
      </div>
      {!canRefund && p.provider !== "stripe" && (
        <small className="muted">Store purchases are refunded by Apple or Google, not here.</small>
      )}
      {open && (
        <form className="inline-form" onSubmit={(e) => void submit(e)}>
          <label>
            Amount ({p.currency.toUpperCase()})
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={left / 100}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            Reason
            <select value={reason} onChange={(e) => setReason(e.target.value as RefundReason)}>
              {REASONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="grow">
            Note
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="actions">
            <button type="submit" className="danger" disabled={busy || !(Number(amount) > 0)}>
              Refund {Number(amount) > 0 ? money(Math.round(Number(amount) * 100), p.currency) : ""}
            </button>
            <button type="button" className="ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <Alert error={error} />
      {done && (
        <p className="notice success" role="status">
          {done}
        </p>
      )}
    </div>
  );
}
