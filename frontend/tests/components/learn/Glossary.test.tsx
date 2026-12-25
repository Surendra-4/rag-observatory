import { fireEvent, render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Glossary, findTerms } from "@/components/learn/Glossary";
import { GLOSSARY, GLOSSARY_GROUPS } from "@/lib/learn/glossary";
import { NOWHERE, at, linkIn, press } from "./stage";

const ALL = Object.keys(GLOSSARY).length;

const open = () => render(<Glossary arrival={NOWHERE} />);
const glossary = () => within(at("glossary"));
const shown = () => [...at("glossary").querySelectorAll("dl > div")].map(({ id }) => id);
const groups = () => [...at("glossary").querySelectorAll("h3")].map((title) => title.textContent);
const field = () => glossary().getByLabelText("Find a term");
const find = (words: string) => fireEvent.change(field(), { target: { value: words } });

describe("finding a term", () => {
  it("takes the plain name, the usual term and its short form", () => {
    expect(findTerms("Word search")[0]).toBe("bm25");
    expect(findTerms("bm25")[0]).toBe("bm25");
    expect(findTerms("reciprocal rank")[0]).toBe("rrf");
    expect(findTerms("RRF")[0]).toBe("rrf");
  });

  it("knows the other names that people look for", () => {
    const sought = { "keyword search": "bm25", "semantic search": "vector-search", "vector database": "vector-store", reranking: "reranker", "top k": "top-k", "hybrid search": "hybrid-search" };
    for (const [words, id] of Object.entries(sought)) expect(findTerms(words), words).toContain(id);
  });

  it("makes nothing of capitals, hyphens, underscores and spaces", () => {
    expect(findTerms("cross-encoder")).toContain("reranker");
    for (const words of ["Cross-Encoder", "CROSS ENCODER", "  cross   encoder "]) expect(findTerms(words)).toEqual(findTerms("cross-encoder"));
    expect(findTerms("reasoning_effort")[0]).toBe("reasoning-effort"); // as a provider writes it, and as Ask shows it
  });

  it("puts the terms that go by the words before those that only speak of them", () => {
    const found = findTerms("recall");
    const byName = found.filter((id) => `${GLOSSARY[id].name} ${GLOSSARY[id].term}`.toLowerCase().includes("recall"));
    expect(byName.length).toBeGreaterThan(0);
    expect(found.length).toBeGreaterThan(byName.length);
    expect(found.slice(0, byName.length)).toEqual(byName);
  });
});

describe("the glossary", () => {
  it("has every term under its group, with what it means and where on the page it comes up", () => {
    open();
    expect(glossary().getByRole("status")).toHaveTextContent(`${ALL} terms`);
    expect(shown().sort()).toEqual(Object.keys(GLOSSARY).sort());
    expect(groups()).toEqual(GLOSSARY_GROUPS.map(({ title }) => title));
    expect(at("bm25")).toHaveTextContent(GLOSSARY.bm25.definition);
    // The step that goes by the term comes first, then the others that use it.
    expect(at("bm25").querySelector("a")).toHaveAttribute("href", "/learn#step-word_search");
    expect(linkIn(at("hnsw"), "Graph")).toHaveAttribute("href", "/learn#index-hnsw");
    expect(linkIn(at("nprobe"), "Clusters")).toHaveAttribute("href", "/learn#setting-nprobe");
    expect(linkIn(at("trees"), "Trees")).toHaveAttribute("href", "/learn#index-trees");
    expect(linkIn(at("pca_d"), "Your own")).toHaveAttribute("href", "/learn#setting-pca_d");
  });

  it("shows what was looked for, and says how many there are", () => {
    open();
    find("recall");
    expect(shown()).toEqual(findTerms("recall"));
    expect(glossary().getByRole("status")).toHaveTextContent(`${findTerms("recall").length} terms with “recall”`);
    expect(groups()).toEqual([]);
    find("   ");
    expect(shown()).toHaveLength(ALL);
  });

  it("says when there is nothing, and brings every term back", () => {
    open();
    find("zebra");
    expect(shown()).toEqual([]);
    expect(glossary().getByRole("status")).toHaveTextContent("0 terms with “zebra”");
    press(glossary().getByRole("button", { name: "Show every term" }));
    expect(shown()).toHaveLength(ALL);
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("drops the filter for someone who is sent to a term, and keeps it for anyone else", () => {
    const { rerender } = open();
    find("zebra");
    rerender(<Glossary arrival={{ id: "step-merge", goThere: true }} />);
    expect(field()).toHaveValue("zebra");
    rerender(<Glossary arrival={{ id: "rrf", goThere: false }} />); // returned to with Back
    expect(field()).toHaveValue("zebra");
    rerender(<Glossary arrival={{ id: "rrf", goThere: true }} />);
    expect(field()).toHaveValue("");
    expect(at("rrf")).toHaveAttribute("data-here");
  });
});
