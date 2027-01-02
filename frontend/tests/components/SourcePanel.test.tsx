import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SourcePanel } from "@/components/citations/SourcePanel";
import type { RetrievalResult } from "@/lib/api";

function mockResult(over: Partial<RetrievalResult> = {}): RetrievalResult {
  return {
    text: "Photosynthesis converts light energy into chemical energy.",
    chunk_id: "doc_a:0:abcd1234",
    doc_id: "doc_a",
    document_name: "biology.pdf",
    source_path: "/tmp/biology.pdf",
    page_number: 3,
    chunk_index: 0,
    hybrid_score: 0.0421,
    rrf_score: 0.0421,
    vector_rank: 1,
    bm25_rank: 2,
    rerank_score: null,
    metadata: {},
    ...over,
  };
}

describe("SourcePanel", () => {
  it("names the file and page, and shows the text", () => {
    render(<SourcePanel sources={[mockResult()]} />);
    expect(screen.getByText("biology")).toBeInTheDocument();
    expect(screen.getByText("page 3")).toBeInTheDocument();
    expect(screen.getByText(/Photosynthesis converts/i)).toBeInTheDocument();
  });

  it("keeps the name of the file in one piece", () => {
    render(<SourcePanel sources={[mockResult({ document_name: "plant-biology.pdf" })]} />);
    expect(within(screen.getByRole("listitem")).getByText("plant-biology")).toHaveClass("inline-block"); // no line ends at its hyphen
  });

  it("shows a long passage to its last word when it is opened, and does not hint at more", () => {
    const table = `${"Room, rent and deposit. ".repeat(40)}Attic | 640 | included`;
    render(<SourcePanel sources={[mockResult({ text: table })]} />);
    expect(screen.getByText(/^Room, rent/)).toHaveTextContent(/ …$/);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText(/^Room, rent/).textContent).toBe(table);
  });

  it("says which passage each of its buttons is about", () => {
    render(<SourcePanel showAll sources={[mockResult(), mockResult({ chunk_id: "doc_a:1:beef", chunk_index: 1 })]} />);
    const [first, second] = screen.getAllByRole("button", { name: "Details" });
    // The test browser puts a space between two elements, where a real one joins them.
    expect(first).toHaveAccessibleDescription(/^biology PDF, page 3 ?, passage 1$/);
    expect(second).toHaveAccessibleDescription(/^biology PDF, page 3 ?, passage 2$/);
  });

  it("marks the passage that was asked for, and in a sheet takes the focus to it", async () => {
    const sources = [mockResult(), mockResult({ chunk_id: "doc_a:1:beef", chunk_index: 1 })];
    const inASheet = (at: number) => <dialog open><SourcePanel showAll sources={sources} focus={{ passage: 2, at }} /></dialog>;
    const { rerender } = render(<SourcePanel showAll sources={sources} focus={{ passage: 2, at: 1 }} />);
    await new Promise((done) => requestAnimationFrame(done));
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "true");
    expect(document.body).toHaveFocus(); // beside the answer the keyboard stays where it was
    rerender(inASheet(2));
    await waitFor(() => expect(screen.getAllByRole("listitem")[1]).toHaveFocus());
  });

  it("says so when the server sent only the beginning of a passage, once it is opened", () => {
    const text = "Room, rent and deposit. ".repeat(40).trim();
    const said = `These are its first ${text.length} characters, of 48,211 characters in all.`;
    const { rerender } = render(<SourcePanel sources={[mockResult({ text, chars: 48_211 })]} />);
    expect(screen.queryByText(said)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText(said)).toBeInTheDocument();
    expect(screen.getByText(/^Room, rent/).textContent).toBe(`${text}\u00a0…`); // the space holds the dots to the last word
    // A whole one, and one from a conversation saved before its length was sent.
    for (const chars of [text.length, null, undefined]) {
      rerender(<SourcePanel sources={[mockResult({ text, chars })]} />);
      expect(screen.queryByText(/^These are its first/)).toBeNull();
      expect(screen.getByText(/^Room, rent/).textContent).toBe(text);
    }
  });

  it("says that a passage is not the one the answer was written from, where its file was cut anew since", () => {
    const { rerender } = render(<SourcePanel sources={[mockResult({ cut_since: true })]} />);
    expect(screen.getByText(/is cut differently now/)).toBeInTheDocument();
    rerender(<SourcePanel sources={[mockResult({ cut_since: false })]} />);
    expect(screen.queryByText(/is cut differently now/)).toBeNull();
  });

  it("says that a passage does not begin at the start of the text, before it is opened too", () => {
    render(<SourcePanel sources={[mockResult({ text: "leaf’s surface absorbs light.", chunk_index: 4 })]} />);
    expect(screen.getByText(/surface absorbs light/).textContent).toBe("…\u00a0leaf’s surface absorbs light.");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText(/surface absorbs light/).textContent).toBe("…\u00a0leaf’s surface absorbs light.");
  });

  it("keeps how it was found and the exact scores one press away", () => {
    render(<SourcePanel sources={[mockResult({ rerank_score: 7.42 })]} />);
    expect(screen.queryByText(/RRF/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("Placed 2nd for your words and 1st for your meaning.")).toBeInTheDocument();
    for (const text of ["RRF 0.0421", "vec #1", "bm25 #2", "rerank 7.42", "doc_a:0:abcd1234"]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  const light = mockResult({ text: "Plants are green. Photosynthesis converts light energy. Roots take up water." });
  const other = mockResult({ chunk_id: "doc_b:0:beef0001", document_name: "x.pdf", text: "Nothing to do with it." });

  it("shows a passage without the line breaks of its page, and marks a whole sentence", () => {
    const text = "Sunlight falls on every leaf of the plant from the early morning on. In the green parts photosynthesis\nconverts light energy into sugar. Roots take up water.";
    const { container } = render(<SourcePanel sources={[mockResult({ text })]} reference="photosynthesis converts light energy" />);
    expect(container.querySelector("mark")?.textContent).toBe("In the green parts photosynthesis converts light energy into sugar.");
    expect(container.querySelector("p[dir=auto]")?.textContent).toBe(text.replace("\n", " "));
  });

  it("shows only the passages that say so, and offers the rest", () => {
    const { container } = render(<SourcePanel sources={[other, light]} reference="how does photosynthesis use light energy?" />);
    expect(container.querySelector("mark")).toHaveTextContent("Photosynthesis converts light energy.");
    expect(screen.queryByText("x")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 other passage" }));
    expect(screen.getByText("x")).toBeInTheDocument();
  });

  it("falls back to the best passage when no sentence is a clear match", () => {
    const { container } = render(<SourcePanel sources={[other, light]} reference="quarterly revenue" />);
    expect(container.querySelector("mark")).toBeNull();
    expect(screen.getByText("x")).toBeInTheDocument();
    expect(screen.queryByText("biology")).toBeNull();
  });

  it("shows everything for a plain search", () => {
    render(<SourcePanel sources={[other, light]} reference="photosynthesis light" showAll />);
    expect(screen.getByText("x")).toBeInTheDocument();
    expect(screen.getByText("biology")).toBeInTheDocument();
  });
});
