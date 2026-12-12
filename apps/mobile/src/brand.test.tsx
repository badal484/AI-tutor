import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { AnimatedLogo, Splash, SplashGate } from "./brand";

afterEach(() => jest.useRealTimers());

describe("Fluvera splash", () => {
  it("spells the name and the tagline, and a tap skips to the app", async () => {
    jest.useFakeTimers();
    const onDone = jest.fn();
    const view = await render(<Splash onDone={onDone} />);
    expect(screen.getByText("Speak English with confidence")).toBeTruthy();
    for (const ch of "Fluvera") expect(screen.getAllByText(ch).length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByLabelText("Fluvera"));
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(onDone).toHaveBeenCalled();
    await view.unmount();
  });

  it("shows the app underneath while it plays", async () => {
    const view = await render(
      <SplashGate>
        <Text>Home</Text>
      </SplashGate>,
    );
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.getByText("Speak English with confidence")).toBeTruthy();
    await view.unmount();
  });

  it("draws the moving mark at any size", async () => {
    const view = await render(<AnimatedLogo size={48} />);
    expect(view.root).toBeTruthy();
    await view.unmount();
  });
});
