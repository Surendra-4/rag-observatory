import * as React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Part } from "@/components/indexes/lab/measure/Part";
import { Onward } from "@/components/ui/Arrow";
import { buttonClass } from "@/components/ui/Button";
import { RowTitle } from "@/components/ui/DataTable";
import { RefMark, Reference, References } from "@/components/ui/Reference";
import { Thread, ThreadStep } from "@/components/ui/Thread";

/** Classes that hold without a pointer: those with no variant such as `hover:` before them. */
const atRest = (element: Element) => element.className.toString().split(/\s+/).filter((name) => !name.includes(":"));

describe("what can be pressed looks it before it is pointed at", () => {
  it("underlines the name of a row and the title of a source", () => {
    render(
      <>
        <RowTitle href="/files/a">Lecture 1</RowTitle>
        <References><Reference n={1} title="Lecture 2" onOpen={() => {}} /></References>
      </>,
    );
    expect(atRest(screen.getByRole("link", { name: "Lecture 1" }))).toContain("underline");
    expect(atRest(screen.getByRole("button", { name: /Lecture 2/ }))).toContain("underline");
  });

  it("puts a raised source number that can be pressed on a tint, and leaves one that cannot without", () => {
    render(<><RefMark sup n={1} onClick={() => {}} /><RefMark sup n={2} /></>);
    expect(atRest(screen.getByRole("button", { name: "Source 1" }))).toContain("bg-accent-soft");
    expect(screen.getByText("2").closest(".ref-mark")!.innerHTML).not.toContain("bg-accent-soft");
  });

  it("borders the quietest button too", () => {
    expect(buttonClass({ variant: "ghost" }).split(" ")).not.toContain("border-transparent");
  });

  it("puts the chevron of a step next to its name, in what is pressed", () => {
    render(<Thread title="Steps"><ThreadStep id="one" n={1} name="The question">Words</ThreadStep></Thread>);
    const toggle = screen.getByRole("button", { name: "The question" });
    expect(toggle.querySelector("svg")).toBeInTheDocument();
    expect(toggle.closest(".thread-head")!.querySelectorAll("svg")).toHaveLength(1);
  });

  it("keeps the chevron of a folded part of the benchmark beside its words, not at the far end of the line", () => {
    const { container } = render(<Part folded title="Questions">Ten of them</Part>);
    expect(container.querySelector("summary svg")).toBeInTheDocument();
    expect(container.querySelector("details")!.className).not.toContain("justify-between");
  });

  it("gives the arrow after a title no text of its own", () => {
    const { container } = render(<h2>What chunk size should you choose?<Onward /></h2>);
    expect(container.textContent).toBe("What chunk size should you choose?");
    expect(container.querySelector(".onward svg")).toHaveAttribute("aria-hidden", "true");
  });
});
