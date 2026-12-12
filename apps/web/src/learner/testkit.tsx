import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LearnerApi } from "./client.js";
import { LearnerApp } from "./LearnerApp.js";
import { FakeAuth, FakeLive, type FakeServer } from "@ai-tutor/core/testing";

export { FakeAuth, FakeLive, FakeServer, me, type Call } from "@ai-tutor/core/testing";

export function renderApp(
  path: string,
  opts: {
    server: FakeServer;
    auth?: FakeAuth;
    live?: FakeLive;
    now?: () => number;
    goTo?: (url: string) => void;
  },
) {
  const auth = opts.auth ?? new FakeAuth();
  const live = opts.live ?? new FakeLive();
  const api = new LearnerApi(() => auth.token(), "http://api.test", opts.server.fetcher);
  const r = render(
    <MemoryRouter initialEntries={[path]}>
      <LearnerApp auth={auth} services={{ api, live: () => live, now: opts.now, goTo: opts.goTo }} />
    </MemoryRouter>,
  );
  return { ...r, auth, live, api };
}
