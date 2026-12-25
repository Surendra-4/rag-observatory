import { act, fireEvent, render } from "@testing-library/react";
import { vi } from "vitest";
import { LearnPage } from "@/components/learn/LearnPage";
import type { StudySetup } from "@/lib/api/study";
import { setToken } from "@/lib/auth/token";
import { signInAs } from "../../setup/accountServer";
import { json, standInForFetch } from "../../unit/studyServer";

/** A server with numbers of its own, none of which the explanations name as a default. It leaves nothing out. */
export const SETUP: StudySetup = {
  hosted: false,
  cut: { chunk_size: 640, overlap: 90 },
  embedding: { model: "someone/small-reader-v9", dimension: 512, normalized: true },
  search: {
    passages_fetched: 23, merge_constant: 35, passages_sent: 7,
    question_rewriting: { on: true, methods: ["multi_query", "hyde"], follow_ups: true },
    second_reading: { on: true, model: "someone/second-reader" },
  },
  chat_model: { provider: "somebody", provider_label: "Somebody", model: "someone/talker-2" },
  limits: { largest_file_bytes: 44 * 1024 * 1024, passages_per_account: 4321, passages_in_all: null },
  left_out: [],
};

/** What `useAuth` says of who is reading, for a test to put in its place. */
export const READERS = {
  member: { ready: true, status: "authenticated", user: { id: "asha" } },
  visitor: { ready: true, status: "anonymous", user: null },
  /** It is not known yet. */
  someone: { ready: false, status: "loading", user: null },
} as const;

/** The reader came to the top of the page. */
export const NOWHERE = { id: "", goThere: false };

/** A browser announces a changed hash that was typed or returned to. happy-dom announces the router's changes as well. */
let announced: Event | null = null;
const onlyAnnounced = (e: Event) => { if (e !== announced) e.stopImmediatePropagation(); };

/**
 * Another address on the page, by the browser's own means. An entry that the router knows has a state. A typed one has none
 * when it is announced; the frame has the router take it over before the changed hash is announced too.
 */
export function goBy(how: "typing" | "Back", hash: string) {
  act(() => {
    window.history.replaceState({ router: true }, "", hash);
    window.dispatchEvent(new PopStateEvent("popstate", { state: how === "Back" ? { router: true } : null }));
    announced = new HashChangeEvent("hashchange");
    window.dispatchEvent(announced);
  });
}

/** The reader scrolls, or is taken, to this many pixels down the page. */
export const scrolledTo = (y: number) => act(() => {
  window.scrollTo(0, y);
  window.dispatchEvent(new Event("scroll"));
});

/** Puts a part of the page where the reader reads, or none of them. */
export const readerAt = (id: string | null) => act(() => tell(id));
let tell: (id: string | null) => void;

/** What the whole page needs around it. `answer` is what the server says about itself, or nothing while it is starting. */
export function setTheStage(answer: () => StudySetup | null | Promise<StudySetup> = () => SETUP) {
  signInAs("asha");
  window.addEventListener("hashchange", onlyAnnounced, true);
  const parts: Element[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(changed: IntersectionObserverCallback) {
      tell = (id) => changed(parts.map((target) => ({ target, isIntersecting: target.id === id }) as unknown as IntersectionObserverEntry), this as unknown as IntersectionObserver);
    }
    observe(part: Element) { parts.push(part); }
    disconnect() {}
  });
  return standInForFetch(async () => (await answer()) ?? json({ code: "service_unavailable", message: "The server is starting." }, 503));
}

export function clearTheStage() {
  act(() => setToken(null));
  window.removeEventListener("hashchange", onlyAnnounced, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
}

/** The page at an address. Returns the ids of the places it scrolls to, in order. */
export async function openAt(address = "/learn"): Promise<string[]> {
  const places: string[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    places.push(this.id);
  });
  window.history.replaceState(null, "", address);
  await act(async () => { render(<LearnPage />); });
  return places;
}

export const at = (id: string): HTMLElement => {
  const place = document.getElementById(id);
  if (!place) throw new Error(`Nothing on the page has the address #${id}`);
  return place;
};

/** The button that opens and closes a step, a kind of index or a setting. The explanation of its term opens in a dialog. */
export const toggleOf = (place: HTMLElement) => place.querySelector<HTMLButtonElement>("button[aria-expanded]:not([aria-haspopup])")!;
export const isOpen = (place: HTMLElement) => toggleOf(place).getAttribute("aria-expanded") === "true";

export const linkIn = (place: HTMLElement, name: string): HTMLAnchorElement => {
  const link = [...place.querySelectorAll("a")].find(({ textContent }) => textContent === name);
  if (!link) throw new Error(`No link "${name}" in #${place.id}`);
  return link;
};

export const press = (target: Element, keys: MouseEventInit = {}) => {
  fireEvent.pointerDown(target, keys);
  fireEvent.click(target, keys);
};

/** Longer than a pressed link takes to change the address. */
export const aMoment = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 120); }));
