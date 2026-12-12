// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

it("the preview opens on sample data and walks through every page into a lesson", async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    await import("./demo.js");
  });
  await screen.findByText("Hello, Asha");
  const u = userEvent.setup();
  const pages: [string, RegExp][] = [
    ["Progress", /Overall band over time/],
    ["What I remember", /Lives in Pune/],
    ["History", /IELTS mock test/],
    ["Account", /Free plan/],
  ];
  for (const [link, text] of pages) {
    await u.click(screen.getByRole("link", { name: link }));
    await waitFor(() => expect(document.querySelector("main")!.textContent).toMatch(text));
  }
  // Plans: the pretend checkout comes straight back to the account page with the plan switched on.
  await u.click(screen.getAllByRole("link", { name: "See plans" })[0]!);
  await u.click(await screen.findByRole("button", { name: "Choose Plus, yearly" }));
  await waitFor(() => expect(document.body.textContent).toMatch(/Your plan is active/));
  await waitFor(() => expect(document.body.textContent).toMatch(/Plus yearly plan/));
  await u.click(screen.getByRole("link", { name: "Practice" }));
  await u.click(await screen.findByRole("button", { name: /start/i }));
  await waitFor(() => expect(document.body.textContent).toMatch(/Hi Asha, good to see you again/), {
    timeout: 4000,
  });
}, 20_000);
