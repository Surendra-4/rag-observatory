import * as React from "react";
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { OpenOnArrival } from "@/components/learn/course/OpenOnArrival";
import { GlossaryPage } from "@/components/learn/GlossaryPage";
import { LearnPage } from "@/components/learn/LearnPage";
import { everyPlace } from "@/components/learn/places";
import { useArrival } from "@/components/learn/useArrival";
import { COURSE } from "@/content/course";
import { GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import { READERS, clearTheStage, setTheStage } from "./stage";

/** The page that the router shows, as `usePathname` names it. */
const at = { path: "/learn" };
vi.mock("next/navigation", () => ({ usePathname: () => at.path }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => READERS.someone }));
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // as OldAddresses.test.tsx: every page of the course is made once

const served = new Map<string, HTMLElement>();
const send = (path: string, page: React.ReactElement) => {
  const place = document.createElement("div");
  place.innerHTML = renderToString(page);
  served.set(path, place);
};
send("/learn", <LearnPage />);
send(GLOSSARY_PATH, <GlossaryPage places={everyPlace()} />);
for (const chapter of COURSE) send(chapterPath(chapter.slug), <ChapterPage chapter={chapter} />);

/** Every link of a page of the course that names a place on one, as [the page it is on, where it leads]. */
const LINKS = [...served].flatMap(([from, page]) => [...page.querySelectorAll("a[href*='#']")].map((link) => {
  const href = link.getAttribute("href")!;
  const [path, id] = href.split("#");
  return { from, to: path || from, id };
})).filter(({ to }) => served.has(to));

describe("the links of the course to a part of a page", () => {
  it("each have that part there", () => {
    expect(LINKS.length).toBeGreaterThan(100);
    expect(LINKS.filter(({ to, id }) => !served.get(to)!.querySelector(`[id="${id}"]`))).toEqual([]);
  });

  it("include the eighteen settings of the kinds of index, each to its own part of the chapter", () => {
    const settings = LINKS.filter(({ from, id }) => from === "/learn" && id.startsWith("setting-"));
    expect(new Set(settings.map(({ id }) => id)).size).toBe(18);
    expect(new Set(settings.map(({ to }) => to))).toEqual(new Set(["/learn/vector-indexes"]));
  });
});

describe("a link that leads to another page of the course", () => {
  const scrolled: string[] = [];
  beforeEach(() => {
    setTheStage();
    scrolled.length = 0;
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { scrolled.push(this.id); });
  });
  afterEach(() => { vi.restoreAllMocks(); clearTheStage(); });

  function Front() {
    useArrival();
    return <p>the guide</p>;
  }
  /** As the router does it: the new page is made while the one before is still up, and the address changes as it goes in. */
  function Chapter() {
    React.useInsertionEffect(() => { window.history.pushState({}, "", "/learn/vector-indexes#setting-nlist"); }, []);
    return <><details><summary>More</summary><ul><li id="setting-nlist" tabIndex={-1}>nlist</li></ul></details><OpenOnArrival /></>;
  }

  it("unfolds what holds its part, goes there and gives it the focus", () => {
    at.path = "/learn";
    const { container, rerender } = render(<Front key="guide" />);
    at.path = "/learn/vector-indexes";
    rerender(<Chapter key="chapter" />);
    expect(container.querySelector("details")!.open).toBe(true);
    expect(scrolled).toContain("setting-nlist");
    expect(document.activeElement?.id).toBe("setting-nlist");
  });
});
