import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WhenNear } from "@/components/ui/WhenNear";

const made = vi.fn();
function Drawing() {
  made();
  const [pressed, setPressed] = React.useState(false);
  return <button type="button" onClick={() => setPressed(true)}>{pressed ? "pressed" : "a drawing"}</button>;
}
/** With something on the page that changes, as the sign-in does soon after the page has come. */
const Known = React.createContext(false);
const Page = ({ known = false }: { known?: boolean }) => <Known.Provider value={known}><p>{known ? "known" : "not known"}</p><WhenNear><Drawing /></WhenNear></Known.Provider>;

/** Tells every watcher whether what it watches is near. */
let tell: (near: boolean) => void;
let wrong: unknown[];
let root: Root | undefined;
let place: HTMLElement;

beforeEach(() => {
  made.mockClear();
  wrong = [];
  root = undefined;
  place = document.body.appendChild(document.createElement("div"));
  const watchers = new Set<() => void>();
  let isNear = false;
  tell = (near) => { isNear = near; watchers.forEach((watcher) => watcher()); };
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly seen: (entries: unknown[]) => void) {}
    private readonly watcher = () => this.seen([{ isIntersecting: isNear }]);
    observe() { watchers.add(this.watcher); }
    disconnect() { watchers.delete(this.watcher); }
  });
  vi.spyOn(console, "error").mockImplementation((...said) => { wrong.push(said); });
});
afterEach(() => {
  act(() => root?.unmount());
  place.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("leaves what the server sent as it is until someone comes near, whatever else changes on the page, and then brings it to life", async () => {
  place.innerHTML = renderToString(<Page />);
  const sent = screen.getByText("a drawing");
  made.mockClear();
  await act(async () => { root = hydrateRoot(place, <Page />, { onRecoverableError: (error) => { wrong.push(error); } }); });
  await act(async () => { root!.render(<Page known />); });
  act(() => tell(false));
  expect(screen.getByText("known")).toBeInTheDocument();
  expect(screen.getByText("a drawing")).toBe(sent);
  expect(made).not.toHaveBeenCalled();

  await act(async () => tell(true));
  act(() => screen.getByText("a drawing").click());
  expect(screen.getByText("pressed")).toBeInTheDocument();
  expect(wrong).toEqual([]);
});

it("is alive from the start on a page that opens in the browser", () => {
  render(<Page />);
  act(() => screen.getByText("a drawing").click());
  expect(screen.getByText("pressed")).toBeInTheDocument();
});
