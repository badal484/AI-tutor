import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Icon } from "../icons.js";
import { formatDateTime, minutes, Show, useApi, useAsync } from "../state.js";
import { MODE_ICON, PageHead } from "../ui.js";

export function History() {
  const { t } = useTranslation();
  const api = useApi();
  const list = useAsync(() => api.sessions(), []);
  return (
    <>
      <PageHead title={t("history.title")} />
      <Show a={list}>
        {(l) =>
          l.items.length === 0 ? (
            <section className="card center empty">
              <span className="tile">
                <Icon name="clock" size={24} />
              </span>
              <p className="muted">{t("history.empty")}</p>
              <Link className="button" to="/practice">
                {t("home.start")}
              </Link>
            </section>
          ) : (
            <section className="card">
              <ul className="rows">
                {l.items.map((s) => {
                  const body = (
                    <>
                      <span className="tile">
                        <Icon name={MODE_ICON[s.mode]} size={20} />
                      </span>
                      <span className="grow">
                        <strong>{t(`modes.${s.mode}`)}</strong>
                        <span className="muted small">
                          {formatDateTime(s.created_at)} · {minutes(s.billable_s)} min
                        </span>
                      </span>
                      {s.report_status && (
                        <span className={s.report_status === "ready" ? "pill success" : "pill warning"}>
                          {t("history.report")} ·{" "}
                          {s.report_status === "ready"
                            ? t("history.status.ready")
                            : t("history.status.pending")}
                        </span>
                      )}
                      {s.report_status && <Icon name="chevronRight" className="icon chev" />}
                    </>
                  );
                  return (
                    <li key={s.id}>
                      {s.report_status ? (
                        <Link className="row-item" to={`/sessions/${s.id}`}>
                          {body}
                        </Link>
                      ) : (
                        <div className="row-item">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )
        }
      </Show>
    </>
  );
}
