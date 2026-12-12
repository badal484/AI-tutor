/** Band arithmetic in IELTS half-band steps. */
export const BAND_MIN = 0;
export const BAND_MAX = 9;

export const clampBand = (x: number): number => Math.min(BAND_MAX, Math.max(BAND_MIN, x));

/** Nearest half band. Ties go up, which matches IELTS overall rounding (.25 → .5, .75 → next whole). */
export const roundHalf = (x: number): number => clampBand(Math.round(x * 2 + 1e-9) / 2);
export const roundHalfDown = (x: number): number => clampBand(Math.floor(x * 2 + 1e-9) / 2);
export const roundHalfUp = (x: number): number => clampBand(Math.ceil(x * 2 - 1e-9) / 2);

export const isHalfBand = (x: number): boolean =>
  Number.isFinite(x) && x >= BAND_MIN && x <= BAND_MAX && Math.abs(x * 2 - Math.round(x * 2)) < 1e-9;
