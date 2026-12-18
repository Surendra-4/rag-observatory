import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

  it("keeps how it was found and the exact scores one press away", () => {
    render(<SourcePanel sources={[mockResult({ rerank_score: 7.42 })]} />);
    expect(screen.queryByText(/RRF/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("Placed 2nd for your words and 1st for your meaning.")).toBeInTheDocument();
    for (const text of ["RRF 0.0421", "vec #1", "bm25 #2", "rerank 7.42", "doc_a:0:abcd1234"]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  const light = mockResult({ text: "Plants are green. Photosynthesis converts light energy. Roots take up water." });
  const other = mockResult({ chunk_id: "doc_b:0:beef0001", document_name: "x.pdf", text: "Nothing to do with it." });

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
