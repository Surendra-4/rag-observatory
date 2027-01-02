import * as React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ChapterAt from "@/app/learn/[slug]/page";
import { withWords as markPost } from "@/components/findings/withWords";
import { withWords as markChapter } from "@/components/learn/course/withWords";
import { GlossaryWord, Helped, NEW_WORDS, Passages, firstWords } from "@/components/learn/words";
import { COURSE } from "@/content/course";
import { POSTS } from "@/content/findings";
import { GLOSSARY } from "@/lib/learn/glossary";
import { learnHref } from "@/lib/learn/terms";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous", user: null }) }));

const marks = () => firstWords((words, id) => `<${id}:${words}>`);

describe("the first time a new word stands in the text of a screen", () => {
  it("is marked, and not the next time", () => {
    const mark = marks();
    expect(mark("The passages are read, then each passage gets an embedding.")).toBe("The <chunk:passages> are read, then each passage gets an <embedding:embedding>.");
    expect(mark("A reranker reads the passages again.")).toBe("A <reranker:reranker> reads the passages again.");
  });

  it("is left alone inside a link, a quoted number, code and italics", () => {
    const text = "[passages](/files) of {site/passage_size:chars}, `passages`, *passages*";
    expect(marks()(text)).toBe(text);
  });

  it("counts as met where the text already marks it as that term", () => {
    const mark = marks();
    mark("a [passage](chunk) and [BM25](learn:bm25)");
    expect(mark("passages ranked by BM25")).toBe("passages ranked by BM25");
  });

  it("does not take the room Indexes, or indexing, for a vector index", () => {
    expect(marks()("In Indexes you can see them. Indexing is done. Each index is built.")).toBe("In Indexes you can see them. Indexing is done. Each <vector-index:index> is built.");
  });

  it("changes no chapter and no post but for the marks, and marks a word once at most", () => {
    const unmarked = (value: unknown): string => JSON.stringify(value).replace(/\[([^[\]]+)\]\((?:help:)?(?:chunk|embedding|vector-index|bm25|reranker|top-k)\)/g, "$1");
    for (const chapter of COURSE) {
      const marked = markChapter(chapter);
      expect(unmarked(marked), chapter.slug).toBe(unmarked(chapter));
      const found = JSON.stringify(marked).match(/\(help:[a-z0-9-]+\)/g) ?? [];
      expect(new Set(found).size, chapter.slug).toBe(found.length);
    }
    for (const post of POSTS) expect(unmarked(markPost(post)), post.slug).toBe(unmarked(post));
  });

  it("can be pressed on a chapter's page as it is served", async () => {
    render(await ChapterAt({ params: Promise.resolve({ slug: "search" }) }));
    const words = screen.getAllByRole("link").filter((link) => link.hasAttribute("data-word"));
    expect(words.map((word) => word.getAttribute("href"))).toContain(learnHref("chunk"));
  });

  it("has an entry in the glossary for each of the words", () => {
    for (const id of Object.keys(NEW_WORDS)) expect(GLOSSARY).toHaveProperty([id]);
  });
});

describe("pressing a new word", () => {
  it("says what it means where the reader is, with the way to the longer version", () => {
    render(<p><GlossaryWord of="chunk">passages</GlossaryWord></p>);
    const word = screen.getByRole("link", { name: "passages" });
    expect(word).toHaveAttribute("href", learnHref("chunk"));
    // The press is taken: the reader stays on the page.
    expect(fireEvent.click(word)).toBe(false);
    const panel = screen.getByRole("dialog");
    expect(within(panel).getByText(GLOSSARY.chunk.definition)).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Read more" })).toHaveAttribute("href", learnHref("chunk"));
  });

  it("is left to the browser when a key is held for a new tab", () => {
    render(<GlossaryWord of="bm25">BM25</GlossaryWord>);
    expect(fireEvent.click(screen.getByRole("link", { name: "BM25" }), { metaKey: true })).toBe(true);
  });

  it("keeps the sentence as it was written", () => {
    const { container } = render(<><p><Helped text="Build indexes over your passages." words={["vector-index", "chunk"]} /></p><p><Passages n={1} /></p></>);
    expect(Array.from(container.querySelectorAll("p"), (one) => one.textContent)).toEqual(["Build indexes over your passages.", "1 passage"]);
    expect(screen.getAllByRole("link").map((one) => one.textContent)).toEqual(["indexes", "passages", "passage"]);
  });
});
