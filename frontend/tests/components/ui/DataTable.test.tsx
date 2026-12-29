import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DataTable, useSorted } from "@/components/ui/DataTable";

const INDEXES = [
  { name: "Small passages", recall: 0.8, built: null },
  { name: "all words", recall: 0.95, built: 3 },
  { name: "Large passages", recall: 0.6, built: 12 },
];

function Indexes() {
  const { rows, sort, onSort } = useSorted(INDEXES, { name: (i) => i.name, recall: (i) => i.recall, built: (i) => i.built });
  return (
    <DataTable caption="Your indexes" sort={sort} onSort={onSort} head={[{ label: "Name", sort: "name" }, { label: "Recall", right: true, sort: "recall" }, { label: "Built", right: true, sort: "built" }, "Kind"]}>
      {rows.map((i) => <tr key={i.name}><td>{i.name}</td><td>{i.recall}</td><td>{i.built}</td><td>Flat</td></tr>)}
    </DataTable>
  );
}

const names = () => screen.getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent);
const header = (name: string) => screen.getByRole("columnheader", { name });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("DataTable", () => {
  it("leaves the rows alone until someone sorts, and says nothing", () => {
    render(<Indexes />);
    expect(screen.getByRole("table", { name: "Your indexes" })).toBeInTheDocument();
    expect(names()).toEqual(["Small passages", "all words", "Large passages"]);
    expect(header("Name")).not.toHaveAttribute("aria-sort");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.queryByRole("button", { name: "Kind" })).toBeNull();
  });

  it("sorts words from A, and the other way on a second press, and tells a screen reader", () => {
    render(<Indexes />);
    press("Name");
    expect(names()).toEqual(["all words", "Large passages", "Small passages"]);
    expect(header("Name")).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByRole("status")).toHaveTextContent("Sorted by Name, A to Z.");
    press("Name");
    expect(names()).toEqual(["Small passages", "Large passages", "all words"]);
    expect(header("Name")).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("status")).toHaveTextContent("Sorted by Name, Z to A.");
  });

  it("sorts numbers from the largest, and marks only the column it is sorted by", () => {
    render(<Indexes />);
    press("Name");
    press("Recall");
    expect(names()).toEqual(["all words", "Small passages", "Large passages"]);
    expect(header("Recall")).toHaveAttribute("aria-sort", "descending");
    expect(header("Name")).not.toHaveAttribute("aria-sort");
    expect(screen.getByRole("status")).toHaveTextContent("Sorted by Recall, largest first.");
  });

  it("sorts dates from the newest, and says so in those words", () => {
    const asked = vi.fn();
    render(<DataTable sort={null} onSort={asked} head={[{ label: "Joined", sort: "joined", date: true }]}><tr><td>1</td></tr></DataTable>);
    press("Joined");
    expect(asked).toHaveBeenLastCalledWith({ by: "joined", down: true });
    expect(screen.getByRole("status")).toHaveTextContent("Sorted by Joined, newest first.");
  });

  it("keeps rows without a value at the end either way", () => {
    render(<Indexes />);
    press("Built");
    expect(names()).toEqual(["Large passages", "all words", "Small passages"]);
    press("Built");
    expect(names()).toEqual(["all words", "Large passages", "Small passages"]);
  });
});

describe("a DataTable that is sorted by something it cannot compare", () => {
  it("fails, and does not show the rows as if they were sorted", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const Wrong = () => {
      const { rows } = useSorted(INDEXES, { name: (i) => i.name } as Record<string, (i: (typeof INDEXES)[number]) => string>, { by: "nmae" });
      return <p>{rows.length}</p>;
    };
    expect(() => render(<Wrong />)).toThrow("“nmae”");
    quiet.mockRestore();
  });
});

describe("a DataTable on a phone", () => {
  it("leaves out a column that another cell has on its second line, and does not count it as out of sight", () => {
    render(
      <DataTable caption="Ways" head={[{ label: "Way", under: "Kept" }, { label: "Kept", wideOnly: true }, "Found"]}>
        <tr><td>Rounded</td><td className="max-sm:hidden">8 bits</td><td>99%</td></tr>
      </DataTable>,
    );
    const [way, kept, found] = screen.getAllByRole("columnheader");
    expect(way).toHaveTextContent("WayKept");
    expect(kept).toHaveClass("max-sm:hidden");
    const frame = screen.getByRole("table").parentElement!;
    const place = (element: Element, start: number, width: number) => { element.getBoundingClientRect = () => new DOMRect(start, 0, width, 40); };
    place(frame, 0, 300);
    place(way, 0, 150);
    place(found, 150, 100);
    // As the stylesheet does it there: it has no place at all.
    kept.style.display = "none";
    place(kept, -500, 0);
    fireEvent.scroll(frame);
    expect(screen.queryByRole("button")).toBeNull();
    kept.style.display = "";
    fireEvent.scroll(frame);
    expect(screen.getByRole("button")).toHaveTextContent("Back to the first columns");
  });

  it("is as narrow as its words let it: the width a table asks for is for wider screens", () => {
    render(<DataTable caption="Requests" minWidth="30rem" head={["Endpoint"]}><tr><td>/health</td></tr></DataTable>);
    const table = screen.getByRole("table");
    expect(table.style.getPropertyValue("--least")).toBe("30rem");
    expect(table).toHaveClass("sm:min-w-[var(--least)]");
    expect(table.style.minWidth).toBe("");
  });
});

describe("a DataTable wider than its frame", () => {
  const FILES = <DataTable caption="Files" head={["Name", "Pages", "Passages", "Added"]}><tr><td>a</td><td>1</td><td>4</td><td>today</td></tr></DataTable>;

  afterEach(() => vi.unstubAllGlobals());

  /** Lays out columns of 150, 100, 100 and 250 pixels in a frame of 300, `left` of them gone from sight. A first column that is pinned stays where it is. */
  function lay(left: number, { widths = [150, 100, 100, 250], pinned = false, turned = false } = {}) {
    const frame = screen.getByRole("table").parentElement!;
    const place = (element: Element, start: number, width: number) => {
      element.getBoundingClientRect = () => new DOMRect(turned ? 300 - start - width : start, 0, width, 40);
    };
    frame.style.direction = turned ? "rtl" : "ltr";
    place(frame, 0, 300);
    screen.getAllByRole("columnheader").forEach((heading, i) => {
      place(heading, pinned && i === 0 ? 0 : widths.slice(0, i).reduce((sum, width) => sum + width, -left), widths[i]);
    });
    return frame;
  }
  function scrollTo(...to: Parameters<typeof lay>) {
    const frame = lay(...to);
    fireEvent.scroll(frame);
    return frame;
  }
  const edges = () => [...document.querySelectorAll("[data-more]")].map((edge) => edge.getAttribute("data-more"));
  const more = () => screen.queryByRole("button")?.textContent ?? null;

  it.each([["from the left", false], ["from the right", true]])("shows on which side there are more columns and says how many, where the text runs %s", (_, turned) => {
    render(FILES);
    expect([edges(), more()]).toEqual([[], null]);
    scrollTo(0, { turned });
    expect([edges(), more()]).toEqual([["after"], "2 more columns"]); // the third is cut off
    scrollTo(150, { turned });
    expect([edges(), more()]).toEqual([["before", "after"], "1 more column"]);
    scrollTo(300, { turned });
    expect([edges(), more()]).toEqual([["before"], "Back to the first columns"]);
    scrollTo(0, { turned, widths: [100, 60, 60, 80] });
    expect([edges(), more()]).toEqual([[], null]);
  });

  it.each([["from the left", false, 1], ["from the right", true, -1]])("brings the next column that is not whole to the front, and at the end the first ones, where the text runs %s", (_, turned, way) => {
    render(FILES);
    const frame = scrollTo(0, { turned });
    const [by, to] = [vi.spyOn(frame, "scrollBy"), vi.spyOn(frame, "scrollTo")];
    fireEvent.click(screen.getByRole("button"));
    expect(by).toHaveBeenLastCalledWith({ left: 250 * way, behavior: "smooth" });
    scrollTo(0, { turned, widths: [500, 100, 100, 100] }); // one that is wider than the frame is gone through in parts
    fireEvent.click(screen.getByRole("button"));
    expect(by).toHaveBeenLastCalledWith({ left: 300 * way, behavior: "smooth" });
    scrollTo(300, { turned });
    fireEvent.click(screen.getByRole("button"));
    expect(to).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
  });

  it("jumps there for someone who asked for less motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    render(FILES);
    const by = vi.spyOn(scrollTo(0), "scrollBy");
    fireEvent.click(screen.getByRole("button"));
    expect(by).toHaveBeenLastCalledWith({ left: 250, behavior: "auto" });
  });

  it("can be scrolled with the keyboard, as long as there is something to scroll to", () => {
    render(FILES);
    expect(screen.queryByRole("region")).toBeNull();
    expect(scrollTo(0)).toBe(screen.getByRole("region", { name: "Files" }));
    expect(scrollTo(0)).toHaveAttribute("tabindex", "0");
    scrollTo(0, { widths: [100, 60, 60, 80] });
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("notices when its rows make it wider than its frame, and when only its columns change", () => {
    const resized = new Map<Element, () => void>();
    vi.stubGlobal("ResizeObserver", class {
      look: () => void;
      constructor(look: () => void) { this.look = look; }
      observe(box: Element) { resized.set(box, this.look); }
      disconnect() {}
    });
    render(FILES);
    lay(0);
    act(() => resized.get(screen.getByRole("table"))!());
    expect(screen.getByRole("region", { name: "Files" })).toHaveAttribute("tabindex", "0");
    expect(more()).toBe("2 more columns");
    lay(0, { widths: [250, 100, 100, 150] }); // 600 in all, as before
    act(() => resized.get(screen.getByRole("columnheader", { name: "Name" }))!());
    expect(more()).toBe("3 more columns");
  });

  it("raises the column that stays in place over the ones that go under it, on one ground with them", () => {
    render(React.cloneElement(FILES, { pinFirst: true }));
    const frame = scrollTo(120, { pinned: true });
    expect([edges(), more()]).toEqual([["after"], "1 more column"]); // the edge of that column says the rest
    expect(frame).toHaveAttribute("data-under");
    expect(frame).toHaveClass("bg-[var(--ground)]"); // that of the page, or of the card it is in
    expect(frame.querySelector("tbody")!.className).toContain("[&>tr>:first-child]:bg-[var(--ground)]");
    const by = vi.spyOn(frame, "scrollBy");
    fireEvent.click(screen.getByRole("button"));
    expect(by).toHaveBeenLastCalledWith({ left: 80, behavior: "smooth" }); // to where that column ends
    scrollTo(0, { pinned: true });
    expect(frame).not.toHaveAttribute("data-under");
  });
});

describe("a compact DataTable", () => {
  it("breaks a long heading in two at its middle and nowhere else, one without an arrow only where it must, and is as narrow as its words let it", () => {
    const head = ["Index", { label: "Questions per second", right: true }, { label: "Memory for the vectors", right: true, sort: "size" }];
    const { rerender } = render(<DataTable compact caption="Measured" head={head} onSort={() => {}}><tr><td>a</td><td>1</td><td>2</td></tr></DataTable>);
    /** What stays on one line of a heading that may take two. */
    const lines = () => screen.getAllByRole("columnheader").map((heading) => [...heading.querySelectorAll("span.whitespace-nowrap")].map((line) => line.textContent));
    expect(lines()).toEqual([[], ["Questions", "per second"], ["Memory for", "the vectors"]]);
    expect(screen.getByRole("columnheader", { name: "Questions per second" })).toHaveClass("whitespace-normal");
    expect(screen.getByRole("table").style.getPropertyValue("--least")).toBe("0");
    // Two lines whatever room there is, for the arrow's sake; the other takes one line where it can.
    const widths = (name: string) => screen.getByRole("columnheader", { name }).querySelector("span.whitespace-nowrap")!.parentElement!.className;
    expect([widths("Memory for the vectors"), widths("Questions per second")]).toEqual(["w-min", ""]);
    fireEvent.click(screen.getByRole("button", { name: "Memory for the vectors" }));
    expect(screen.getByRole("status")).toHaveTextContent("Sorted by Memory for the vectors, largest first.");

    rerender(<DataTable caption="Measured" head={head} onSort={() => {}}><tr><td>a</td><td>1</td><td>2</td></tr></DataTable>);
    expect(lines()).toEqual([[], [], []]);
    expect(screen.getByRole("columnheader", { name: "Questions per second" })).toHaveClass("whitespace-nowrap");
  });
});
