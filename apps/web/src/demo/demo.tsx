import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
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
const services = { api, live: () => new ScriptedLesson() };

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="demo-banner">
      Preview with sample data. Sign-in, voice and payments are not connected.
    </div>
    <MemoryRouter initialEntries={["/"]}>
      <LearnerApp auth={auth} services={services} />
    </MemoryRouter>
  </StrictMode>,
);
