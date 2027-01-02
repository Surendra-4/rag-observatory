import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UserStatsPanel } from "@/components/dashboard/UserStatsPanel";
import { held, json, standInForFetch } from "../unit/studyServer";

afterEach(() => vi.unstubAllGlobals());

// Four times it only searched, and twice it also answered: six searches, as the server counts them.
const STATS = { searches: 4, asks: 2, retrievals: 6, documents_ingested: 1, chunks_ingested: 1234, cache_hits: 0, tokens_generated: 0, reset_at: null };

it("gives no number before it has one, and asks again when none came", async () => {
  const first = held<Response>();
  let answer: Response | Promise<Response> = first.promise;
  standInForFetch(() => answer);
  render(<UserStatsPanel />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading your activity");
  expect(screen.queryByText("Questions asked")).toBeNull();

  await act(async () => first.give(json({ code: "service_unavailable", message: "The server is starting." }, 503)));
  expect(screen.getByRole("alert")).toHaveTextContent("The server is starting.");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText("Questions asked")).toBeNull();

  answer = json({ stats: STATS });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
  const shown = ["Questions asked", "Searches", "Files added", "Passages added"].map((label) => screen.getByText((_, element) => element?.tagName === "DT" && element.textContent === label).parentElement!.textContent);
  expect(shown).toEqual(["Questions asked2", "Searches6", "Files added1", "Passages added1,234"]);
});

it("clears the counts on the second press, and when that fails tries the same again", async () => {
  let reset = () => json({ code: "service_unavailable", message: "The server is starting." }, 503);
  const sent = standInForFetch(({ path }) => (path.endsWith("/reset") ? reset() : json({ stats: STATS })));
  const resets = () => sent.filter(({ path }) => path.endsWith("/reset")).length;
  render(<UserStatsPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Clear my activity" }));
  expect(screen.getByRole("button", { name: "Keep them" })).toHaveFocus();
  // It comes there first, and says what is asked.
  expect(screen.getByRole("button", { name: "Keep them" })).toHaveAccessibleDescription("Set your counts back to zero?");
  expect(resets()).toBe(0);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clear my activity" })); });
  expect(screen.getByRole("alert")).toHaveTextContent("The server is starting.");
  expect(screen.getByText("Questions asked").nextSibling).toHaveTextContent("2");

  reset = () => json({ stats: { ...STATS, asks: 0, searches: 0, retrievals: 0 } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
  expect(resets()).toBe(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Questions asked").nextSibling).toHaveTextContent("0");
});

it("says what to do first where nothing is counted, and only there", async () => {
  let stats = { ...STATS, asks: 0, retrievals: 0, searches: 0, documents_ingested: 0, chunks_ingested: 0 };
  standInForFetch(() => json({ stats }));
  const { unmount } = render(<UserStatsPanel />);
  expect(await screen.findByText(/Nothing is counted yet/)).toHaveTextContent("Nothing is counted yet. Add a file or ask a question.");
  expect(screen.getByRole("link", { name: "Add a file" })).toHaveAttribute("href", "/files");
  expect(screen.getByRole("link", { name: "ask a question" })).toHaveAttribute("href", "/ask");
  unmount();

  stats = { ...stats, asks: 1, retrievals: 1 };
  render(<UserStatsPanel />);
  await screen.findByText("Questions asked");
  expect(screen.queryByText(/Nothing is counted yet/)).toBeNull();
});
