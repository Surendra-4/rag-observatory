import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ToldBlock } from "@/components/learn/course/Blocks";

describe("a table of numbers in a chapter", () => {
  it("keeps a number and what it counts on one line, as a phone's narrow column parted them", () => {
    render(<ToldBlock block={{ type: "table", title: "Times", head: ["Index", "Time to build"], rows: [["Graph", "3 min 20 s"], ["Rounded", "460 ms"]] }} />);
    const cells = screen.getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells).toEqual(["3\u00a0min 20\u00a0s", "460\u00a0ms"]);
  });
});
