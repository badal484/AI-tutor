// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { i18n } from "./i18n.js";
import { Logo } from "./icons.js";
import { Splash, SplashGate } from "./Splash.js";

describe("Fluvera mark and splash", () => {
  it("draws the name letter by letter with the tagline, and a tap skips it", () => {
    const onSkip = vi.fn();
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <Splash onSkip={onSkip} />
      </I18nextProvider>,
    );
    const word = container.querySelector(".splash-word")!;
    expect(word.textContent).toBe("Fluvera");
    expect(word.children).toHaveLength(7);
    expect(container.querySelector(".splash-tag")!.textContent).toBe("Speak English with confidence");
    expect(container.querySelector(".logo-mark.animated")).not.toBeNull();
    container.querySelector<HTMLElement>(".splash")!.click();
    expect(onSkip).toHaveBeenCalled();
  });

  it("stays out of the way in tests and renders the app straight away", () => {
    const { container, getByText } = render(
      <I18nextProvider i18n={i18n}>
        <SplashGate>
          <p>App</p>
        </SplashGate>
      </I18nextProvider>,
    );
    expect(getByText("App")).toBeTruthy();
    expect(container.querySelector(".splash")).toBeNull();
  });

  it("gives every logo its own gradient ids and four voice bars", () => {
    const { container } = render(
      <>
        <Logo />
        <Logo animated />
      </>,
    );
    const ids = [...container.querySelectorAll("linearGradient")].map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(container.querySelectorAll(".logo-mark")[0]!.querySelectorAll(".logo-bar")).toHaveLength(4);
    expect(container.querySelectorAll(".logo-shine")).toHaveLength(1);
  });
});
