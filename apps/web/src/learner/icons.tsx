import { useId, type SVGProps } from "react";
import {
  BRAND_STOPS,
  FILLED_ICONS,
  ICON_PATHS,
  LOGO_BAR_CY,
  LOGO_BAR_W,
  LOGO_BARS,
  LOGO_BUBBLE,
  type IconName,
} from "@ai-tutor/core";

export type { IconName };

export function Icon({
  name,
  size = 20,
  title,
  ...rest
}: { name: IconName; size?: number; title?: string } & SVGProps<SVGSVGElement>) {
  const filled = FILLED_ICONS.has(name);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke={filled ? "none" : "currentColor"}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      className="icon"
      {...rest}
    >
      {title && <title>{title}</title>}
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** The app's mark: a speech bubble with sound waves. */
/** An id that is safe inside an SVG `url(#…)` reference. */
function useSvgId(prefix: string): string {
  return prefix + useId().replace(/[^a-zA-Z0-9_-]/g, "");
}

/**
 * Fluvera's mark. With `animated`, the voice bars move like speech, a light sweeps across the tile and
 * the bubble breathes; all of it stops for people who ask for reduced motion (styles.css).
 */
export function Logo({ size = 32, animated = false }: { size?: number; animated?: boolean }) {
  const id = useSvgId("logo");
  const clip = useSvgId("logo-clip");
  const shine = useSvgId("logo-shine");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={animated ? "logo-mark animated" : "logo-mark"}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={BRAND_STOPS[0]} />
          <stop offset="0.55" stopColor={BRAND_STOPS[1]} />
          <stop offset="1" stopColor={BRAND_STOPS[2]} />
        </linearGradient>
        <clipPath id={clip}>
          <rect width="32" height="32" rx="9" />
        </clipPath>
        <linearGradient id={shine} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${id})`} />
      {animated && (
        <g clipPath={`url(#${clip})`}>
          <g transform="skewX(-20)">
            <rect className="logo-shine" x="-12" y="-2" width="9" height="36" fill={`url(#${shine})`} />
          </g>
        </g>
      )}
      <path className="logo-bubble" d={LOGO_BUBBLE} fill="#fff" />
      {LOGO_BARS.map((bar, i) => (
        <rect
          key={bar.cx}
          className="logo-bar"
          x={bar.cx - LOGO_BAR_W / 2}
          y={LOGO_BAR_CY - bar.h / 2}
          width={LOGO_BAR_W}
          height={bar.h}
          rx={LOGO_BAR_W / 2}
          fill={`url(#${id})`}
          style={{ animationDelay: `${i * 0.16}s` }}
        />
      ))}
    </svg>
  );
}

/** Google's four-colour "G", as its sign-in branding asks for on the button. */
export function GoogleG({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="icon">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/** A circular gauge: `value` of `max`, with the label in the middle. */
export function Ring({
  value,
  max,
  size = 120,
  stroke = 10,
  tone = "brand",
  children,
}: {
  value: number;
  max: number;
  size?: number;
  stroke?: number;
  tone?: "brand" | "accent" | "success" | "light";
  children?: React.ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, max > 0 ? value / max : 0));
  const id = useSvgId("ring");
  return (
    <div className={`ring ring-${tone}`} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        {tone === "brand" && (
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2={size} y2={size} gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#6a5cff" />
              <stop offset="0.55" stopColor="#9b4dff" />
              <stop offset="1" stopColor="#ff6b8b" />
            </linearGradient>
          </defs>
        )}
        <circle cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} className="ring-track" fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          className="ring-value"
          style={tone === "brand" ? { stroke: `url(#${id})` } : undefined}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${c * f} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="ring-label">{children}</div>
    </div>
  );
}
