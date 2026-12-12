import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import { PilotApp } from "./App.js";
import { authFromEnv } from "./learner/auth.js";
import { LearnerApp } from "./learner/LearnerApp.js";
import "./styles.css";

const auth = authFromEnv();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        {/* The scoring pilot's record and grade pages, unchanged, under /pilot. */}
        <Route path="/pilot/*" element={<PilotApp />} />
        <Route path="/*" element={<LearnerApp auth={auth} />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
