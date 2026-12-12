import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { formatDateTime, minutes, Show, useApi, useAsync } from "../state.js";

export function History() {
  const { t } = useTranslation();
  const api = useApi();
  const list = useAsync(() => api.sessions(), []);
  return (
    <div className="stack">
      <h1>{t("history.title")}</h1>
      <Show a={list}>
        {(l) =>
          l.items.length === 0 ? (
            <p className="muted">{t("history.empty")}</p>
          ) : (
            <ul className="list">
              {l.items.map((s) => (
                <li key={s.id}>
                  <span>
                    <strong>{t(`modes.${s.mode}`)}</strong> · {formatDateTime(s.created_at)} ·{" "}
                    {minutes(s.billable_s)} min
                  </span>
                  {s.report_status && (
                    <Link to={`/sessions/${s.id}`}>
                      {t("history.report")} (
                      {s.report_status === "ready" ? t("history.status.ready") : t("history.status.pending")})
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Show>
    </div>
  );
}
