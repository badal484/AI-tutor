import { afterEach, describe, expect, it } from "vitest";
import { initErrorReporting, reportError, scrubEvent, setErrorReporter } from "../src/errors.js";

afterEach(() => setErrorReporter(null));

describe("agent error reports", () => {
  it("does nothing without a DSN and never throws from a broken reporter", async () => {
    await initErrorReporting({});
    expect(() => reportError(new Error("x"))).not.toThrow();
    setErrorReporter({
      capture: () => {
        throw new Error("reporter down");
      },
    });
    expect(() => reportError(new Error("x"), { session_id: "s1" })).not.toThrow();
  });

  it("drops the request, the user and anything the learner said", () => {
    const e = scrubEvent({
      request: { url: "x" },
      user: { id: "u" },
      extra: { transcript: "my answer", text: "hi", room: "s_1" },
    });
    expect(e).toEqual({ extra: { room: "s_1" } });
  });
});
