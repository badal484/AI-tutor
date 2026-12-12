import { useTranslation } from "react-i18next";
import type { ProgressPoint } from "@ai-tutor/core";
import { Icon } from "../icons.js";
import { formatBand, formatDate, minutes, Show, useApi, useAsync } from "../state.js";
import { CriteriaBars, PageHead } from "../ui.js";

const W = 640;
const H = 240;
const PAD = 32;
const BOTTOM = 28;
const MIN_BAND = 3;
const MAX_BAND = 9;

/** Overall band per scored lesson, with the likely range as a band behind the line. */
export function BandChart({ points }: { points: ProgressPoint[] }) {
  const { t } = useTranslation();
  const pts = points.filter((p) => p.overall !== null || p.range !== null);
  if (pts.length === 0) return null;
  const x = (i: number) =>
    PAD + (pts.length === 1 ? (W - 2 * PAD) / 2 : (i * (W - 2 * PAD)) / (pts.length - 1));
  const y = (b: number) => H - BOTTOM - ((b - MIN_BAND) / (MAX_BAND - MIN_BAND)) * (H - BOTTOM - PAD / 2);
  const mid = (p: ProgressPoint) => p.overall ?? (p.range ? (p.range[0] + p.range[1]) / 2 : MIN_BAND);
  const line = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(mid(p)).toFixed(1)}`)
    .join(" ");
  const ranged = pts.filter((p) => p.range);
  const area =
    ranged.length > 1
      ? [
          ...pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(p.range?.[1] ?? mid(p))}`),
          ...pts
            .map((p, i) => ({ p, i }))
            .reverse()
            .map(({ p, i }) => `L${x(i)},${y(p.range?.[0] ?? mid(p))}`),
          "Z",
        ].join(" ")
      : null;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("progress.chart")} className="chart">
      {[4, 5, 6, 7, 8, 9].map((b) => (
        <g key={b}>
          <line x1={PAD} x2={W - PAD} y1={y(b)} y2={y(b)} className="grid" />
          <text x={4} y={y(b) + 4} className="axis">
            {b}
          </text>
        </g>
      ))}
      {area && <path d={area} className="range" />}
      <path d={line} className="line" fill="none" />
      {pts.map((p, i) => (
        <text key={`x${p.session_id}`} x={x(i)} y={H - 6} className="x">
          {formatDate(p.at)}
        </text>
      ))}
      {pts.map((p, i) => (
        <circle key={p.session_id} cx={x(i)} cy={y(mid(p))} r={5} className="pt">
          <title>
            {formatDate(p.at)}:{" "}
            {p.overall !== null
              ? formatBand(p.overall)
              : `${formatBand(p.range![0])}–${formatBand(p.range![1])}`}
          </title>
        </circle>
      ))}
    </svg>
  );
}

export function Progress() {
  const { t } = useTranslation();
  const api = useApi();
  const p = useAsync(() => api.progress(), []);
  return (
    <>
      <PageHead title={t("progress.title")} />
      <Show a={p}>
        {(d) => {
          const scored = d.points.filter((x) => x.overall !== null || x.range !== null);
          if (scored.length === 0)
            return (
              <section className="card center empty">
                <span className="tile">
                  <Icon name="trend" size={24} />
                </span>
                <p className="muted">{t("progress.empty")}</p>
              </section>
            );
          const band = (x: (typeof scored)[number]) => x.overall ?? (x.range![0] + x.range![1]) / 2;
          const first = scored[0]!;
          const last = scored[scored.length - 1]!;
          const change = band(last) - band(first);
          const secs = scored.reduce((n, x) => n + x.scored_seconds, 0);
          return (
            <>
              <div className="grid-3">
                <section className="card kpi">
                  <span className="eyebrow">{t("progress.latest")}</span>
                  <span className="value">{formatBand(band(last))}</span>
                </section>
                <section className="card kpi">
                  <span className="eyebrow">{t("progress.change")}</span>
                  <span className="value">
                    {change >= 0 ? "+" : "−"}
                    {formatBand(Math.abs(change))}
                  </span>
                  <span className={change >= 0 ? "delta" : "delta down"}>
                    <Icon name="trend" size={16} /> {formatBand(band(first))} → {formatBand(band(last))}
                  </span>
                </section>
                <section className="card kpi">
                  <span className="eyebrow">{t("progress.lessons")}</span>
                  <span className="value">{scored.length}</span>
                </section>
                <section className="card kpi">
                  <span className="eyebrow">{t("progress.spoken")}</span>
                  <span className="value">{minutes(secs)}</span>
                </section>
              </div>
              <section className="card">
                <h2>{t("progress.chart")}</h2>
                <BandChart points={d.points} />
              </section>
              {Object.keys(last.criteria).length > 0 && (
                <section className="card">
                  <h2>{t("progress.bySkill")}</h2>
                  <CriteriaBars bands={last.criteria} />
                </section>
              )}
            </>
          );
        }}
      </Show>
    </>
  );
}
