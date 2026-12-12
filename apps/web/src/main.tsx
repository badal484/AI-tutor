import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import { PilotApp } from "./App.js";
import { noMfa } from "./admin/mfa.js";
import { authFromEnv, SupabaseAuth } from "./learner/auth.js";
import { LearnerApp } from "./learner/LearnerApp.js";
import "./styles.css";

const auth = authFromEnv();
// The staff console loads only for /admin, so learners never download it.
const AdminApp = lazy(() => import("./admin/AdminApp.js").then((m) => ({ default: m.AdminApp })));
const mfa = auth instanceof SupabaseAuth ? auth : noMfa;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        {/* The scoring pilot's record and grade pages, unchanged, under /pilot. */}
        <Route path="/pilot/*" element={<PilotApp />} />
        <Route
          path="/admin/*"
          element={
            <Suspense fallback={null}>
              <AdminApp auth={auth} mfa={mfa} />
            </Suspense>
          }
        />
        <Route path="/*" element={<LearnerApp auth={auth} />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
