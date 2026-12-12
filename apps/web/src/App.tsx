import { useEffect, useState } from "react";
import { getConfig, type PilotConfig } from "./api.js";
import { CONSENT_VERSION } from "./consent.js";
import { GradePage } from "./pages/GradePage.js";
import { RecordPage } from "./pages/RecordPage.js";
import "./pilot.css";

type Tab = "record" | "upload" | "grade";
const TABS: { id: Tab; label: string }[] = [
  { id: "record", label: "Record an answer" },
  { id: "upload", label: "Upload a recording" },
  { id: "grade", label: "Grade (trainers)" },
];

const tabFromHash = (): Tab => {
  const h = window.location.hash.replace("#", "");
  return (TABS.find((t) => t.id === h)?.id ?? "record") as Tab;
};

export function PilotApp() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [config, setConfig] = useState<PilotConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    getConfig()
      .then(setConfig)
      .catch((e: Error) => setError(`Can't reach the API: ${e.message}`));
  }, []);

  const mismatch = config && config.consentVersion !== CONSENT_VERSION;

  return (
    <main className="pilot">
      <header>
        <h1>AI Tutor scoring pilot</h1>
        <nav>
          {TABS.map((t) => (
            <a key={t.id} href={`#${t.id}`} aria-current={tab === t.id ? "page" : undefined}>
              {t.label}
            </a>
          ))}
        </nav>
      </header>
      {error && <p className="error">{error}</p>}
      {mismatch && (
        <p className="error">
          This page's consent text ({CONSENT_VERSION}) doesn't match the API ({config.consentVersion}). Update
          both before recording.
        </p>
      )}
      {config && !mismatch && tab === "record" && <RecordPage config={config} mode="record" />}
      {config && !mismatch && tab === "upload" && <RecordPage config={config} mode="upload" />}
      {tab === "grade" && <GradePage />}
    </main>
  );
}
