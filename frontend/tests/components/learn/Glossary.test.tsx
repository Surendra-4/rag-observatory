import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { termsAnchor } from "@/components/learn/anchors";
import { Glossary } from "@/components/learn/Glossary";
import { GlossaryPage } from "@/components/learn/GlossaryPage";
import { everyPlace, placesOf } from "@/components/learn/places";
import { findTerms } from "@/components/learn/terms";
import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryId } from "@/lib/learn/glossary";
import { NOWHERE, at, clearTheStage, linkIn, press, setTheStage } from "./stage";
import { expectAccessible } from "../../setup/accessible";

vi.mock("next/link", () => import("./RouterLink"));

const IDS = Object.keys(GLOSSARY) as GlossaryId[];
const PLACES = everyPlace();

const open = () => render(<Glossary arrival={NOWHERE} places={PLACES} />);
const glossary = () => within(at("glossary"));
const shown = () => [...at("glossary").querySelectorAll("dl > div")].map(({ id }) => id);
const groups = () => [...at("glossary").querySelectorAll("h2")].map((title) => title.textContent);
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
    const sought = { "keyword search": "bm25", "semantic search": "vector-search", "vector database": "vector-store", reranking: "reranker", "top k": "top-k", "hybrid search": "hybrid-search", "semantic chunking": "semantic-chunking", colbert: "colbert", metadata: "metadata" };
    for (const [words, id] of Object.entries(sought)) expect(findTerms(words), words).toContain(id);
  });

  it("makes nothing of capitals, hyphens, underscores and spaces, and finds nothing for no words", () => {
    expect(findTerms("cross-encoder")).toContain("reranker");
    for (const words of ["Cross-Encoder", "CROSS ENCODER", "  cross   encoder "]) expect(findTerms(words)).toEqual(findTerms("cross-encoder"));
    expect(findTerms("reasoning_effort")[0]).toBe("reasoning-effort"); // as a provider writes it, and as Ask shows it
    expect(findTerms(" - ")).toEqual([]);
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
  it("has every term under its group, with what it means and where in the course it comes up", () => {
    open();
    expect(glossary().getByRole("status")).toHaveTextContent(`${IDS.length} terms`);
    expect(shown().sort()).toEqual([...IDS].sort());
    expect(groups()).toEqual(GLOSSARY_GROUPS.map(({ title }) => title));
    for (const { id: group } of GLOSSARY_GROUPS) expect([...at(termsAnchor(group)).querySelectorAll("dl > div")].map(({ id }) => id)).toEqual(IDS.filter((id) => GLOSSARY[id].group === group));
    expect(at("bm25")).toHaveTextContent(GLOSSARY.bm25.definition);
    // The step that goes by the term comes first, then the others that use it.
    expect(at("bm25").querySelector("a")).toHaveAttribute("href", "/learn/search#step-word_search");
    expect(linkIn(at("hnsw"), "Graph")).toHaveAttribute("href", "/learn/vector-indexes#index-hnsw");
    expect(linkIn(at("nprobe"), "Clusters")).toHaveAttribute("href", "/learn/vector-indexes#setting-nprobe");
    expect(linkIn(at("trees"), "Trees")).toHaveAttribute("href", "/learn/vector-indexes#index-trees");
    expect(linkIn(at("pca_d"), "Your own")).toHaveAttribute("href", "/learn/vector-indexes#setting-pca_d");
    // One that only a chapter tells leads to the section that does.
    expect(linkIn(at("semantic-chunking"), "Cutting into passages")).toHaveAttribute("href", "/learn/chunking#where");
  });

  it("gives both names of a term, and one only where they are the same", () => {
    open();
    expect(at("bm25").querySelector("dt")).toHaveTextContent(/^Word search BM25$/);
    expect(at("faiss").querySelector("dt")).toHaveTextContent(/^FAISS$/);
  });

  it("shows what was looked for, and says how many there are", () => {
    open();
    find("recall");
    expect(shown()).toEqual(findTerms("recall"));
    expect(glossary().getByRole("status")).toHaveTextContent(`${findTerms("recall").length} terms with “recall”`);
    expect(groups()).toEqual([]);
    find("   ");
    expect(shown()).toHaveLength(IDS.length);
  });

  it("says when there is nothing, and brings every term back", () => {
    open();
    find("zebra");
    expect(shown()).toEqual([]);
    expect(glossary().getByRole("status")).toHaveTextContent("0 terms with “zebra”");
    press(glossary().getByRole("button", { name: "Show every term" }));
    expect(shown()).toHaveLength(IDS.length);
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("drops the filter for someone who is sent to a term, and keeps it for anyone else", () => {
    const { rerender } = open();
    find("zebra");
    rerender(<Glossary arrival={{ id: "terms-files", goThere: true }} places={PLACES} />);
    expect(field()).toHaveValue("zebra");
    rerender(<Glossary arrival={{ id: "rrf", goThere: false }} places={PLACES} />); // returned to with Back
    expect(field()).toHaveValue("zebra");
    rerender(<Glossary arrival={{ id: "rrf", goThere: true }} places={PLACES} />);
    expect(field()).toHaveValue("");
    expect(at("rrf")).toHaveAttribute("data-here");
  });
});

describe("the page of the glossary", () => {
  beforeEach(() => { setTheStage(); });
  afterEach(clearTheStage);

  it("is served whole: every term with its meaning and its places, nothing hidden, every address once", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<GlossaryPage places={PLACES} />);
    expect([...page.querySelectorAll("h1")].map(({ textContent }) => textContent)).toEqual(["Glossary"]);
    expect(page.querySelectorAll("[hidden]")).toHaveLength(0);
    for (const id of IDS) {
      const entry = page.querySelector(`[id="${id}"]`)!;
      expect(entry.textContent, id).toContain(GLOSSARY[id].definition);
      expect([...entry.querySelectorAll("a")].map((link) => link.getAttribute("href")), id).toEqual(placesOf(id).map(({ href }) => href));
    }
    const ids = [...page.querySelectorAll("[id]")].map(({ id }) => id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect([...page.querySelectorAll<HTMLAnchorElement>("nav[aria-label=Contents] a")].filter((link) => !ids.includes(link.getAttribute("href")!.slice(1)))).toEqual([]);
  });

  it("brings whoever is sent to a term there, puts the focus on it and marks it", async () => {
    const places: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { places.push(this.id); });
    window.history.replaceState(null, "", "/learn/glossary#bm25");
    await act(async () => { render(<GlossaryPage places={PLACES} />); });
    expect(places).toEqual(["bm25"]);
    expect(at("bm25")).toHaveFocus();
    expect([...document.querySelectorAll("[data-here]")].map(({ id }) => id)).toEqual(["bm25"]);
    expect(screen.getByRole("link", { name: "All chapters" })).toHaveAttribute("href", "/learn");
    window.history.replaceState(null, "", "/learn");
  });
});

it("the glossary breaks none of the rules of accessibility that a program can tell", async () => {
  await act(async () => { render(<main><GlossaryPage places={PLACES} /></main>); });
  await expectAccessible();
}, 60_000);
