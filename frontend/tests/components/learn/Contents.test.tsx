import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostContents } from "@/components/findings/PostContents";
import { Contents } from "@/components/learn/Contents";

vi.mock("next/link", () => import("./RouterLink"));

const PARTS = [{ id: "one", title: "The first" }, { id: "two", title: "The second" }, { id: "three", title: "The third" }];

/** Puts the reader at a part of the page, or at none: between two of them, or above the first. */
let reading: (id: string | null) => void;
/** How far the first part is below the top of the window. */
let first = 0;

beforeEach(() => {
  first = 0;
  const watched: Element[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(tell: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
      reading = (id) => act(() => tell(watched.map((target) => ({ target, isIntersecting: target.id === id }))));
    }
    observe(part: Element) { watched.push(part); }
    disconnect() {}
  });
});

const page = (contents: React.ReactNode) => {
  render(<>{contents}{PARTS.map(({ id }) => <section key={id} id={id} />)}</>);
  vi.spyOn(document.getElementById("one")!, "getBoundingClientRect").mockImplementation(() => ({ top: first }) as DOMRect);
};
const contents = () => within(screen.getByRole("navigation", { name: "Contents" }));
const marked = () => contents().getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "location").map((link) => link.textContent);

describe.each([["a page", <Contents key="page" parts={PARTS} />], ["a post", <PostContents key="post" parts={PARTS} />]])("the contents of %s", (_, shown) => {
  it("mark the first part from the start, then the one that is being read", () => {
    page(shown);
    expect(marked()).toEqual(["The first"]);
    reading("two");
    expect(marked()).toEqual(["The second"]);
    reading(null);
    expect(marked()).toEqual(["The second"]); // on the way to the next one
  });

  it("mark the first part again for whoever goes back to the top at once", () => {
    page(shown);
    reading("three");
    first = window.innerHeight;
    reading(null);
    expect(marked()).toEqual(["The first"]);
  });

  it("are behind a button too, with the same part marked", () => {
    page(shown);
    fireEvent.click(contents().getByRole("button", { name: "Contents" }));
    const menu = within(screen.getByRole("menu", { name: "Contents" }));
    expect(menu.getAllByRole("menuitem").map((item) => [item.textContent, item.getAttribute("href")])).toEqual([["The first", "#one"], ["The second", "#two"], ["The third", "#three"]]);
    expect(menu.getByRole("menuitem", { current: "page" })).toHaveTextContent("The first");
  });

  it("are in a bar that says which part is being read, and the arrow keys go through their list", () => {
    page(shown);
    const bar = contents().getByRole("button", { name: "Contents" }).closest(".contents-bar")!;
    expect(bar).toHaveTextContent("The first");
    reading("two");
    expect(bar).toHaveTextContent("The second");
    fireEvent.click(contents().getByRole("button", { name: "Contents" }));
    const item = (name: string) => screen.getByRole("menuitem", { name });
    expect(item("The first")).toHaveFocus();
    fireEvent.keyDown(item("The first"), { key: "End" });
    expect(item("The third")).toHaveFocus();
    fireEvent.keyDown(item("The third"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(contents().getByRole("button", { name: "Contents" })).toHaveFocus();
  });
});

it("numbers the parts in the list behind the button as in the one beside the page, and names the number in the bar", () => {
  page(<Contents parts={PARTS} numbered />);
  reading("two");
  expect(document.querySelector(".contents-bar")).toHaveTextContent("II2The second");
  fireEvent.click(contents().getByRole("button", { name: "Contents" }));
  const lists = [contents().getAllByRole("link")[0].closest("ol")!, screen.getAllByRole("menuitem")[0].closest("ul")!];
  // The numbers are drawn by the stylesheet: "I" would otherwise be the first letter of every entry, for whoever types to find one.
  for (const list of lists) expect(list.className).toMatch(/numbered/);
});

it("has the page begin under its bar, and what a link leads to as well", () => {
  const css = readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");
  expect(css).toMatch(/main:has\(\.contents-bar\) \{ padding-top: var\(--contents-bar\); \}/);
  expect(css).toMatch(/html:has\(\.contents-bar\) \{ scroll-padding-top: calc\(6\.5rem \+ var\(--contents-bar\)\); \}/);
});
