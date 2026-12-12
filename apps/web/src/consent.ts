/**
 * The consent volunteers agree to before recording. CONSENT_VERSION must equal PILOT_CONSENT_VERSION
 * in apps/api/src/modules/pilot/types.ts; change both together whenever this text changes.
 */
export const CONSENT_VERSION = "pilot-consent-2026-12";

export const CONSENT_TEXT = [
  "This recording is for a research pilot that tests whether an automatic scorer agrees with trained IELTS examiners.",
  "Your recording is stored privately. Only the project team and the trainers who grade it can listen to it.",
  "We store a speaker code, your first language and accent group, never your name.",
  "Your recording, its transcript and its grades are used only to test and improve the scorer.",
  "You can withdraw at any time by giving the team your speaker code; the recording and everything linked to it is then deleted.",
];
