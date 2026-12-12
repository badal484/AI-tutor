import { LearnerCoreApi } from "@ai-tutor/core";
import { FakeAuth, FakeLive, type FakeServer } from "@ai-tutor/core/testing";
import { render } from "@testing-library/react-native";
import { App } from "./App";
import type { Services } from "./state";

export { FakeAuth, FakeLive, FakeServer, me } from "@ai-tutor/core/testing";

/** What the app did on the phone: links it opened, text it shared, device-local flags. */
export class FakeDevice {
  opened: string[] = [];
  shared: { title: string; text: string }[] = [];
  settingsOpened = 0;
  flags = new Map<string, string>();
}

/** Services backed by fakes: the API talks to `server`, the phone is `device`. */
export async function services(
  server: FakeServer,
  opts: { auth?: FakeAuth; live?: FakeLive; device?: FakeDevice; now?: () => number } = {},
): Promise<Services> {
  const auth = opts.auth ?? new FakeAuth();
  const live = opts.live ?? new FakeLive();
  const device = opts.device ?? new FakeDevice();
  let n = 0;
  return {
    api: new LearnerCoreApi({
      token: () => auth.token(),
      base: "http://api.test",
      device: "android",
      fetcher: server.fetcher as typeof fetch,
      newId: () => `key-${++n}`,
    }),
    live: () => live,
    openUrl: async (url) => void device.opened.push(url),
    share: async (title, text) => void device.shared.push({ title, text }),
    openSettings: async () => void device.settingsOpened++,
    store: {
      get: async (k) => device.flags.get(k) ?? null,
      set: async (k, v) => void device.flags.set(k, v),
    },
    ...(opts.now ? { now: opts.now } : {}),
  };
}

export async function renderApp(opts: {
  server: FakeServer;
  auth?: FakeAuth;
  live?: FakeLive;
  device?: FakeDevice;
  now?: () => number;
}) {
  const auth = opts.auth ?? new FakeAuth();
  const live = opts.live ?? new FakeLive();
  const device = opts.device ?? new FakeDevice();
  const svc = await services(opts.server, { auth, live, device, ...(opts.now ? { now: opts.now } : {}) });
  const r = await render(<App auth={auth} services={svc} />);
  return { ...r, auth, live, device, api: svc.api };
}
