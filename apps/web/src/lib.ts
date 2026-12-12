/** Small pure helpers, unit tested. */
export const HALF_BANDS = Array.from({ length: 19 }, (_, i) => i / 2);

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Speaker codes are pseudonyms: letters, digits, - and _, never a name with spaces. */
export function speakerCodeProblem(code: string): string | null {
  const c = code.trim();
  if (!c) return "Enter a speaker code";
  if (c.length > 40) return "Keep the code under 40 characters";
  if (!/^[A-Za-z0-9_-]+$/.test(c))
    return "Use letters, digits, - or _ only (a code such as SA-014, not a name)";
  return null;
}

/** Pick a MediaRecorder type the browser supports; the API converts any of them to WAV. */
export function pickMimeType(isSupported: (t: string) => boolean): string | undefined {
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(isSupported);
}

export function extensionFor(mime: string): string {
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg")) return "mp3";
  return "webm";
}

export const ACCENT_LABELS: Record<string, string> = {
  south_asian: "South Asian",
  west_african: "West African",
  east_african: "East African",
  southeast_asian: "Southeast Asian",
  middle_eastern: "Middle Eastern / North African",
  east_asian: "East Asian",
  european: "European (non-UK/Ireland)",
  north_american: "North American",
  british_irish: "British / Irish",
  australian_nz: "Australian / New Zealand",
  other: "Other",
};
