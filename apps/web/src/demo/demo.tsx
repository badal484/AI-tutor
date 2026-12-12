import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useNavigate } from "react-router";
import { FakeAuth } from "@ai-tutor/core/testing";
import { createSampleWorld } from "@ai-tutor/core/sample";
import { LearnerApi } from "../learner/client.js";
import { LearnerApp } from "../learner/LearnerApp.js";
import "../styles.css";

/**
 * A click-through preview of the learner web app with sample data: no API, no sign-in service and no
 * voice. Every call goes to an in-page fake API, and the live lesson plays a scripted conversation.
 */

const { fetcher, ScriptedLesson } = createSampleWorld();

const auth = new FakeAuth({ id: "u1", email: "asha@example.com" });
const api = new LearnerApi(() => auth.token(), "https://demo.invalid", fetcher);
// Payment pages are pretend in the preview: "leaving" for checkout or the portal stays inside the app.
const nav = { go: (_path: string) => {} };
const services = {
  api,
  live: () => new ScriptedLesson(),
  goTo: (url: string) => {
    const u = new URL(url);
    nav.go(u.pathname + u.search);
  },
};
function NavBridge() {
  const navigate = useNavigate();
  nav.go = (path) => void navigate(path);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="demo-banner">
      Preview with sample data. Sign-in, voice and payments are not connected; choosing a plan takes no money.
    </div>
    <MemoryRouter initialEntries={["/"]}>
      <NavBridge />
      <LearnerApp auth={auth} services={services} />
    </MemoryRouter>
  </StrictMode>,
);
