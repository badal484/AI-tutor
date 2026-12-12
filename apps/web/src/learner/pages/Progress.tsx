import { useTranslation } from "react-i18next";
import type { ProgressPoint } from "@ai-tutor/core";
import { formatBand, formatDate, Show, useApi, useAsync } from "../state.js";

const W = 640;
const H = 220;
const PAD = 32;
const MIN_BAND = 3;
const MAX_BAND = 9;

/** Overall band per scored lesson, with the likely range as a band behind the line. */
export function BandChart({ points }: { points: ProgressPoint[] }) {
  const { t } = useTranslation();
  const pts = points.filter((p) => p.overall !== null || p.range !== null);
  if (pts.length === 0) return null;
  const x = (i: number) =>
    PAD + (pts.length === 1 ? (W - 2 * PAD) / 2 : (i * (W - 2 * PAD)) / (pts.length - 1));
  const y = (b: number) => H - PAD - ((b - MIN_BAND) / (MAX_BAND - MIN_BAND)) * (H - 2 * PAD);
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
        <circle key={p.session_id} cx={x(i)} cy={y(mid(p))} r={4} className="dot">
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
    <div className="stack">
      <h1>{t("progress.title")}</h1>
      <Show a={p}>
        {(d) =>
          d.points.some((x) => x.overall !== null || x.range !== null) ? (
            <section className="card">
              <h2>{t("progress.chart")}</h2>
              <BandChart points={d.points} />
            </section>
          ) : (
            <p className="muted">{t("progress.empty")}</p>
          )
        }
      </Show>
    </div>
  );
}
