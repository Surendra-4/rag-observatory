import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FileName } from "@/components/files/FileName";

/** The pieces that a line never breaks inside as long as they fit on one. */
const pieces = (name: string) => {
  const { container } = render(<FileName name={name} />);
  const said = container.querySelector("bdi")!;
  return { said: said.textContent, held: Array.from(said.querySelectorAll(".inline-block.max-w-full"), (piece) => piece.textContent) };
};

describe("the name of a file", () => {
  it("is held together at its hyphens, and reads and copies as it is", () => {
    expect(pieces("verne-moon-novel.txt")).toEqual({ said: "verne-moon-novel", held: ["verne-moon-novel"] });
    expect(pieces("The apollo-11-report  of July 20–24.txt")).toEqual({ said: "The apollo-11-report  of July 20–24", held: ["apollo-11-report", "20–24"] });
  });

  it("is plain text where nothing could break a word", () => {
    expect(pieces("How memory works.pdf")).toEqual({ said: "How memory works", held: [] });
    expect(pieces("Notes - a draft.md")).toEqual({ said: "Notes - a draft", held: [] });
    expect(screen.getByText("How memory works")).toHaveAttribute("dir", "auto");
  });

  it("is plain text on a line that ends in an ellipsis: a browser cuts a box short without one", () => {
    const { container } = render(<FileName name="verne-moon-novel.txt" oneLine />);
    expect(container.innerHTML).toBe("<bdi dir=\"auto\">verne-moon-novel</bdi>");
  });

  it("keeps the order of its words when it mixes two scripts", () => {
    expect(pieces("תרגום user-guide v2.pdf")).toEqual({ said: "תרגום user-guide v2", held: [] });
  });
});
