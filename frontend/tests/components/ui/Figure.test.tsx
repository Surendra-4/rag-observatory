import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DataTable, RowTitle } from "@/components/ui/DataTable";
import { Figure } from "@/components/ui/Figure";
import { FormError } from "@/components/ui/FormError";
import { Numeral, roman } from "@/components/ui/Numeral";
import { PageHeader } from "@/components/ui/Page";
import { Rule } from "@/components/ui/Rule";
import { Section } from "@/components/ui/Section";
import { Help } from "@/components/ui/Term";
import { Thread, ThreadStep } from "@/components/ui/Thread";

const flat = readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8").replace(/\s+/g, " ");

describe("Figure", () => {
  it("is named by its caption", () => {
    render(<Figure caption="Both together find more than either alone."><svg /></Figure>);
    expect(screen.getByRole("figure", { name: "Both together find more than either alone." })).toContainElement(screen.getByText("Both together find more than either alone."));
  });

  it("is counted by the stylesheet, in the order of the page, unless it has a number of its own", () => {
    render(<><Figure caption="One."><p>a</p></Figure><Figure caption="Another." n={7}><p>b</p></Figure></>);
    const [counted, fixed] = screen.getAllByRole("figure");
    expect(counted.matches(".figure:not([data-n])")).toBe(true);
    expect(fixed.matches(".figure:not([data-n])")).toBe(false);
    expect(fixed).toHaveAccessibleName("Figure 7. Another.");
    expect(flat).toContain("body { counter-reset: figure; }");
    expect(flat).toContain(".figure:not([data-n]) { counter-increment: figure; }");
    expect(flat).toContain('.figure:not([data-n]) > figcaption > .figure-number::before { content: "Figure " counter(figure) "."; }');
  });
});

describe("Numeral", () => {
  it("writes a number in roman letters", () => {
    expect([1, 2, 3, 4, 5, 6, 8, 9, 10, 14, 19].map(roman)).toEqual(["I", "II", "III", "IV", "V", "VI", "VIII", "IX", "X", "XIV", "XIX"]);
  });

  it("is read out as a number, not as letters", () => {
    render(<><Numeral n={4} /><Numeral n={1957} arabic /></>);
    expect(screen.getByText("IV")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("4")).toHaveClass("sr-only");
    expect(screen.getByText("1957")).not.toHaveAttribute("aria-hidden");
  });

  it("numbers the steps of a thread", () => {
    render(<Thread title="How"><ThreadStep id="merge" n={3} name="Merge" about="Joins both." /></Thread>);
    expect(within(screen.getByRole("listitem")).getByText("III")).toBeInTheDocument();
  });
});

describe("Rule", () => {
  it("parts two things, and the double one is only seen", () => {
    const { container } = render(<><Rule /><Rule double /></>);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    expect(container.querySelector(".rule-double")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("Section", () => {
  it("is a region with the name of its heading", () => {
    render(<Section title="Your indexes" description="Built from 281 passages." actions={<button type="button">Compare</button>}><p>Inside</p></Section>);
    const section = screen.getByRole("region", { name: "Your indexes" });
    expect(within(section).getByRole("heading", { level: 2, name: "Your indexes" })).toBeInTheDocument();
    expect(section).toHaveTextContent("Built from 281 passages.");
    expect(within(section).getByRole("button", { name: "Compare" })).toBeInTheDocument();
  });

  it("has an address, and can divide another", () => {
    render(<Section title="Benchmark" id="benchmark" level={3} />);
    expect(screen.getByRole("region", { name: "Benchmark" })).toHaveAttribute("id", "benchmark");
    expect(screen.getByRole("heading", { level: 3 })).toHaveAttribute("id", "benchmark-title");
  });
});

describe("the opening of a page", () => {
  it("has its actions under its sentence where a plate stands at the right, and at the right where none does", () => {
    const actions = <button type="button">Add files</button>;
    const { rerender } = render(<PageHeader title="Files" actions={actions} plate={<svg data-testid="plate" />} />);
    const beside = () => screen.getByRole("heading", { level: 1 }).parentElement!;
    expect(beside()).toContainElement(screen.getByRole("button"));
    expect(beside()).not.toContainElement(screen.getByTestId("plate"));
    rerender(<PageHeader title="Files" actions={actions} />);
    expect(beside()).not.toContainElement(screen.getByRole("button"));
  });

  it("keeps its plate on a phone, beside the title, with the sentence and the actions under both", () => {
    render(<PageHeader title="Files" description="4 files." actions={<button type="button">Add files</button>} plate={<svg data-testid="plate" />} />);
    const plate = screen.getByTestId("plate").parentElement!;
    expect(plate).not.toHaveClass("max-sm:hidden");
    expect(plate).toHaveClass("max-sm:row-start-1", "max-sm:col-start-2");
    expect(screen.getByText("4 files.")).toHaveClass("max-sm:col-span-2");
    expect(screen.getByRole("button").parentElement).toHaveClass("max-sm:col-span-2");
  });
});

describe("Help", () => {
  it("explains on a press", () => {
    render(<Help title="Recall" more="/learn#recall">How many of the nearest were found.</Help>);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recall: what it means" }));
    expect(screen.getByRole("dialog", { name: "Recall" })).toHaveTextContent("How many of the nearest were found.");
    expect(screen.getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn#recall");
  });
});

describe("a row of a table", () => {
  it("opens from its title", () => {
    const onClick = vi.fn();
    render(<DataTable caption="Files" head={["Title"]}><tr><td><RowTitle href="/files/a">Apollo 11 Mission Report</RowTitle></td></tr><tr><td><RowTitle onClick={onClick}>Notes</RowTitle></td></tr></DataTable>);
    expect(screen.getByRole("link", { name: "Apollo 11 Mission Report" })).toHaveAttribute("href", "/files/a");
    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps what only a screen reader sees inside its frame, or the page would be as wide as the table", () => {
    render(<DataTable caption="Files" head={["Title", ""]}><tr><td>a</td><td>b</td></tr></DataTable>);
    expect(screen.getByRole("table").parentElement).toHaveClass("relative", "overflow-x-auto");
  });
});

describe("an error", () => {
  it("is told by a sign and words, not only by its colour", () => {
    render(<FormError>That password is not right.</FormError>);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("That password is not right.");
    expect(alert.querySelector("svg")).toBeInTheDocument();
  });
});
