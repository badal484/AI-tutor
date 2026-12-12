import { en } from "@ai-tutor/core";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

/** English only for now; every string goes through a key so other languages can follow (HLD). */
export const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
  initAsync: false,
});
