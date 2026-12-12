/**
 * Line icons drawn on a 24px grid with a 1.8px stroke, shared by the web and phone apps. "play" and
 * "google" are filled shapes; every other icon is a stroke.
 */
export const ICON_PATHS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8",
  micOff:
    "M3 3l18 18M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M19 11a7 7 0 0 1-1.2 3.9M5 11a7 7 0 0 0 10.7 5.9M12 18v3M8 21h8",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
  brain:
    "M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h1V4zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h-1V4z",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  logout: "M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11",
  flame:
    "M12 22c4 0 7-2.7 7-7 0-3.5-2.5-6.5-4-8-.3 2-1.3 3.5-3 4 .5-3-1-6.5-4-9 0 4-5 6.5-5 13 0 4.3 4 7 9 7z",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  repeat: "M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3",
  play: "M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5z",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  chevronRight: "M9 6l6 6-6 6",
  check: "M5 12.5l4.5 4.5L19 7",
  x: "M6 6l12 12M18 6L6 18",
  edit: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  thumbUp: "M7 10v11H4V10zM7 10l4-7a2 2 0 0 1 2.9 2.3L13 10h6a2 2 0 0 1 2 2.4l-1.4 7A2 2 0 0 1 17.6 21H7",
  thumbDown: "M17 14V3h3v11zM17 14l-4 7a2 2 0 0 1-2.9-2.3L11 14H5a2 2 0 0 1-2-2.4l1.4-7A2 2 0 0 1 6.4 3H17",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  sparkle:
    "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
  book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 21V5M8 7h7",
  briefcase: "M3 8h18v12H3zM8 8V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v3M3 13h18",
  chat: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z",
  stopwatch: "M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 9v4l2 2M10 2h4M19 6l1.5-1.5",
  compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5z",
  shield: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z",
  download: "M12 4v11M7 10l5 5 5-5M4 20h16",
  lock: "M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  google:
    "M21 12.2c0-.7-.1-1.3-.2-1.9H12v3.6h5a4.3 4.3 0 0 1-1.9 2.8v2.3h3A9 9 0 0 0 21 12.2zM12 21c2.4 0 4.5-.8 6-2.2l-3-2.3a5.4 5.4 0 0 1-8-2.8H4v2.4A9 9 0 0 0 12 21zM7 13.7a5.4 5.4 0 0 1 0-3.4V7.9H4a9 9 0 0 0 0 8.2zM12 6.6c1.3 0 2.5.5 3.5 1.4l2.6-2.6A9 9 0 0 0 4 7.9l3 2.4a5.4 5.4 0 0 1 5-3.7z",
} as const;

export type IconName = keyof typeof ICON_PATHS;
export const FILLED_ICONS: ReadonlySet<IconName> = new Set<IconName>(["play", "google"]);

/**
 * Fluvera's mark, on a 32px grid: a rounded speech bubble holding a voice level of four bars. The
 * bars are separate shapes so the animated logo can make them "talk".
 */
export const LOGO_BUBBLE =
  "M11.5 7h9a6.5 6.5 0 0 1 6.5 6.5v3a6.5 6.5 0 0 1-6.5 6.5h-5.6l-4.4 3.5c-.7.55-1.6.05-1.6-.8v-3.2A6.5 6.5 0 0 1 5 16.5v-3A6.5 6.5 0 0 1 11.5 7z";
/** The voice bars inside the bubble: centre x and height, all centred on LOGO_BAR_CY. */
export const LOGO_BARS: readonly { cx: number; h: number }[] = [
  { cx: 11.5, h: 4.5 },
  { cx: 14.5, h: 9 },
  { cx: 17.5, h: 6.5 },
  { cx: 20.5, h: 3.5 },
];
export const LOGO_BAR_W = 2.2;
export const LOGO_BAR_CY = 15;
/** The brand gradient: violet to purple to coral. */
export const BRAND_STOPS = ["#6a5cff", "#9b4dff", "#ff6b8b"] as const;
