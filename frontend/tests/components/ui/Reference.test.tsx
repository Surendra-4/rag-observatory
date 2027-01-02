import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Reference, References, RefMark } from "@/components/ui/Reference";

const SOURCES = [["From the Earth to the Moon", "passage 57"], ["Apollo 11 Mission Report", "passage 5"]] as const;

describe("a source", () => {
  it("is set like a reference: its number, its title, its place, and the cited words marked", () => {
    render(<References><Reference n={1} title="From the Earth to the Moon" place="passage 57" before="He supplied them with " quote="sufficient rations for a year" after="." /></References>);
    const source = within(screen.getByRole("list", { name: "Sources" })).getByRole("listitem");
    expect(source).toHaveTextContent("Source 1");
    expect(source).toHaveTextContent("passage 57");
    expect(source).toHaveTextContent("He supplied them with sufficient rations for a year.");
    expect(source.querySelector("cite")).toHaveTextContent("From the Earth to the Moon");
    expect(source.querySelector("mark")).toHaveTextContent(/^sufficient rations for a year$/);
    expect(within(source).queryByRole("button")).toBeNull();
  });

  it.each(["list", "row"] as const)("opens on a press on its title, and says which is on show, in a %s", (layout) => {
    const onOpen = vi.fn();
    render(<References layout={layout}>{SOURCES.map(([title, place], i) => <Reference key={title} n={i + 1} title={title} place={place} lit={i === 1} onOpen={() => onOpen(i + 1)} />)}</References>);
    const [first, second] = screen.getAllByRole("button");
    // Named by all its line shows: one file is often named twice among the sources of an answer.
    expect(first).toHaveAccessibleName("Source 1 From the Earth to the Moon passage 57");
    expect(second).toHaveAccessibleName("Source 2 Apollo 11 Mission Report passage 5");
    expect(screen.getByText("passage 57")).toHaveAttribute("aria-hidden", "true");
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(second).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(first);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("says which one the reader asked to see, and can then be given the focus", () => {
    render(<References><Reference n={1} title="Notes" /><Reference n={2} title="Report" asked /></References>);
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).not.toHaveAttribute("aria-current");
    expect(second).toHaveAttribute("aria-current", "true");
    second.focus();
    expect(second).toHaveFocus();
  });

  it("can be a link, and has room for what else can be done with it", () => {
    const onHide = vi.fn();
    render(<References><Reference n={3} title="Apollo 11 Mission Report" href="/files/a?passage=5" aside={<button type="button" onClick={onHide}>Hide</button>} /></References>);
    expect(screen.getByRole("link", { name: "Source 3 Apollo 11 Mission Report" })).toHaveAttribute("href", "/files/a?passage=5");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});

describe("RefMark", () => {
  it("can be pressed, followed or only read", () => {
    const onClick = vi.fn();
    render(<><RefMark n={2} sup onClick={onClick} /><RefMark n={3} href="#source-3" /><RefMark n={4} label="Not cited: source 4" uncited /></>);
    fireEvent.click(screen.getByRole("button", { name: "Source 2" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Source 3" })).toHaveAttribute("href", "#source-3");
    expect(screen.getByText("Not cited: source 4")).toHaveClass("sr-only");
  });

  it("stays on the line of the word before it, and puts nothing between them that someone would copy", () => {
    const { container } = render(<p>the smallest possible size<RefMark n={1} sup onClick={() => {}} />.</p>);
    expect(container.textContent).toBe("the smallest possible size1.");
    const mark = container.querySelector("p > span")!;
    const css = readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(mark).toHaveClass("ref-mark");
    expect(css).toContain('.ref-mark::before { content: "\\2060"; }'); // a word joiner, which works only together with this:
    expect(css).toContain(".ref-mark { white-space: nowrap; }");
  });
});
