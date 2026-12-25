import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BarRows } from "@/components/findings/BarRows";
import { PostPage } from "@/components/findings/PostPage";
import { ResultTable } from "@/components/findings/ResultTable";
import { post as sample } from "../../setup/samplePost";
import type { Post, Table } from "@/lib/findings/types";

const auth = vi.hoisted(() => ({ reader: { ready: true, status: "authenticated" } }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));

beforeEach(() => { auth.reader = { ready: true, status: "authenticated" }; });

const section = (name: string) => screen.getByRole("region", { name });
const texts = (elements: readonly Element[]) => elements.map((element) => element.textContent);

describe("a post", () => {
  it("is the question, the short answer with its numbers marked, and the parts in their order", () => {
    render(<PostPage post={sample} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(sample.title);
    const result = screen.getByText(/^Short, but not too short\.$/);
    const answer = result.nextElementSibling!;
    expect(answer).toHaveTextContent("With passages of 500 characters the answer was among the first 5 for 86.4% of my questions.");
    expect(texts([...answer.querySelectorAll("mark")])).toEqual(["500 characters", "86.4%"]);
    expect(texts(screen.getAllByRole("heading", { level: 2 }))).toEqual([
      "What I tested", "What came out", "What I think it means", "What I would do", "Where this could be wrong", "Try it yourself", "How it was measured",
    ]);
    expect(answer.nextElementSibling).toHaveTextContent(/^By Surendra, 24 December 2026\. About passages, search and time\.$/);
  });

  it("prints what its texts quote, and sets italics and code", () => {
    render(<PostPage post={sample} />);
    expect(screen.getByText(/^I took /)).toHaveTextContent(/^I took 300 questions and asked each of them 3 times.*a merge constant of 60, vectors of 1\.5 KB,/);
    expect(screen.getByText("chunk_size").tagName).toBe("CODE");
    expect(screen.getByText("Merged, read again", { selector: "em" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[{}*`]/);
  });

  it("names each chart and table, with the sentence that says what to see in it", () => {
    render(<PostPage post={sample} />);
    const figures = screen.getAllByRole("figure");
    expect(figures.map((figure) => figure.querySelector("p, figcaption span[id]")?.textContent)).toEqual([
      "Answers found, by the size of a passage", "Answers found, by how many passages each search brings", "Time per question", "What each part adds", "Three sizes",
      "Everything that was measured", "What an index finds, and how long it takes",
    ]);
    expect(screen.getByRole("figure", { name: "Three sizes" })).toHaveTextContent("Table 1. Three sizesI did not measure the time for the longest passages.");
    // Charts and tables are counted each on their own.
    expect(screen.getByRole("figure", { name: /^Figure 5\. Lines that end/ })).toHaveTextContent("What an index finds, and how long it takes");
    expect(screen.getByRole("figure", { name: /^Figure 1\./ })).toHaveTextContent("The line rises to 86.4% at 500 characters and falls to 70.3% at 3,200 characters.");
  });

  it("has its notes beside the text, under a name of their own", () => {
    render(<PostPage post={sample} />);
    expect(screen.getByRole("complementary", { name: "Vector" })).toHaveTextContent("A list of numbers that stands for what a passage means.");
  });

  it("lists what is on the page, and leads back to all findings", () => {
    render(<PostPage post={sample} />);
    const links = within(screen.getByRole("navigation", { name: "Contents" })).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#tested", "#result", "#means", "#do", "#wrong", "#try", "#method"]);
    for (const link of links) expect(document.querySelector(link.getAttribute("href")!)).not.toBeNull();
    expect(screen.getByRole("link", { name: "All findings" })).toHaveAttribute("href", "/findings");
  });

  it("leads on to the guide and to the nearest posts, if it says where to", () => {
    const { rerender } = render(<PostPage post={sample} />);
    expect(screen.queryByText("Read next")).toBeNull();
    const next = [{ href: "/learn#step-cut", label: "How a file is cut" }, { href: "/findings/near", label: "What is near?" }];
    rerender(<PostPage post={{ ...sample, next }} />);
    const links = within(section("Read next")).getAllByRole("link");
    expect(links.map((link) => ({ href: link.getAttribute("href"), label: link.textContent }))).toEqual(next);
  });

  it("ends with other questions, if there are any", () => {
    const { rerender } = render(<PostPage post={sample} />);
    expect(screen.queryByText("Other questions")).toBeNull();
    rerender(<PostPage post={sample} others={[{ ...sample, slug: "next", title: "What comes next?" }]} />);
    expect(screen.getByRole("link", { name: "What comes next?" })).toHaveAttribute("href", "/findings/next");
  });
});

describe("the way into a room", () => {
  it("leads straight there for someone who is signed in, and past the sign-up for a visitor", () => {
    const { rerender } = render(<PostPage post={sample} />);
    expect(screen.getByRole("link", { name: "Open your files" })).toHaveAttribute("href", "/files");
    expect(screen.queryByText(/You make an account first/)).toBeNull();
    auth.reader = { ready: true, status: "anonymous" };
    rerender(<PostPage post={sample} />);
    expect(screen.getByRole("link", { name: "Open your files" })).toHaveAttribute("href", "/signup?next=%2Ffiles");
    expect(screen.getByText(/You make an account first/)).toBeInTheDocument();
  });

  it("asks nobody to sign up for a page that everyone can read", () => {
    auth.reader = { ready: true, status: "anonymous" };
    const sections = sample.sections.map((one) => (one.id === "try" ? { ...one, blocks: [{ type: "try", text: "Read on.", href: "/learn#bm25", label: "How it works" } as const] } : one));
    render(<PostPage post={{ ...sample, sections } satisfies Post} />);
    expect(screen.getByRole("link", { name: "How it works" })).toHaveAttribute("href", "/learn#bm25");
    expect(screen.queryByText(/You make an account first/)).toBeNull();
  });
});

describe("how it was measured", () => {
  it("is closed until someone opens it, and then says all it takes to do it again", () => {
    const settings = { ...sample.results.made.settings, "draws for an interval": 10000, "random seed": 20261224 };
    render(<PostPage post={{ ...sample, results: { ...sample.results, made: { ...sample.results.made, settings } } }} />);
    const details = section("How it was measured").querySelector("details");
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent("14 min 3 s");
    expect(details).toHaveTextContent("8 virtual processors, 16 GB of memory, no graphics card");
    expect(details).toHaveTextContent(/Invented papers, development set, version 0\.3.*License: CC BY 4\.0/);
    // A name from the code is set as code, and words are words.
    expect(details).toHaveTextContent("Stemmingon");
    expect(details).toHaveTextContent("Draws for an interval10,000Random seed20261224");
    expect(within(details!).getByText("passages_fetched").tagName).toBe("CODE");
    expect(within(details!).queryByText("Stemming", { selector: "code" })).toBeNull();
    expect(within(details!).getByRole("link", { name: "scripts/findings/sample.py", hidden: true })).toHaveAttribute("href", expect.stringMatching(/\/blob\/main\/scripts\/findings\/sample\.py$/));
    expect(within(details!).getByRole("link", { name: "Invented encyclopedia", hidden: true })).toHaveAttribute("href", "https://example.org/encyclopedia");
  });

  it.each(["0123456789abcdef0123456789abcdef01234567", "0123456"])("leads to the commit that ran, where there is one: %s", (commit) => {
    render(<PostPage post={{ ...sample, results: { ...sample.results, made: { ...sample.results.made, commit } } }} />);
    expect(section("How it was measured")).toHaveTextContent("Code it ran0123456");
    expect(screen.getByRole("link", { name: "0123456", hidden: true })).toHaveAttribute("href", expect.stringMatching(new RegExp(`/commit/${commit}$`)));
  });

  it.each(["uncommitted, 2026-12-24", "abc123", ""])("says only the day it ran where there is no commit: “%s”", (commit) => {
    render(<PostPage post={{ ...sample, results: { ...sample.results, made: { ...sample.results.made, commit } } }} />);
    const how = section("How it was measured");
    expect(how).toHaveTextContent(/Run on\d+ \w+ 2026Time it took/);
    expect(how).not.toHaveTextContent(/uncommitted|Code it ran/);
    expect(how.querySelector("a[href*=\"/commit/\"]")).toBeNull();
  });
});

describe("bars", () => {
  const { time, adds } = sample.results.bars;

  it("stand in their author's order, each with its name, its usual term and its number", () => {
    render(<BarRows bars={time} />);
    expect(texts(screen.getAllByRole("listitem"))).toEqual(["Word search BM253.1 ms", "Meaning search vector search8.4 ms", "Merged RRF12 ms", "Merged, read again reranker410 ms"]);
  });

  it("are as long for a share in one chart as in the next, however small the shares are", () => {
    const share = (value: number) => {
      const { container, unmount } = render(<BarRows bars={{ title: "Found", y: { label: "Found", unit: "share" }, bars: [{ name: "a", value }] }} />);
      const width = container.querySelector("rect")!.style.width;
      unmount();
      return width;
    };
    expect(share(0.47)).toContain("47%");
    expect(share(0.64)).toContain("64%");
  });

  it("start at zero, and go the other way below it", () => {
    render(<BarRows bars={adds} />);
    const [merge, , wordings] = screen.getAllByRole("listitem").map((row) => row.querySelector("svg > svg")!);
    const zero = (0.84 / (5.2 + 0.84)) * 100;
    expect(parseFloat(merge.getAttribute("x")!)).toBeCloseTo(zero, 5);
    expect([wordings.getAttribute("x"), parseFloat(wordings.getAttribute("width")!)]).toEqual(["0", expect.closeTo(zero, 5)]);
    expect(screen.getByText("−0.84")).toBeInTheDocument();
    expect(screen.getByText("5.20")).toBeInTheDocument();
  });
});

describe("a table", () => {
  const cells = () => screen.getAllByRole("row").slice(1).map((row) => texts(within(row).getAllByRole("cell")));

  it("has its numbers in line, and a word where nothing was measured", () => {
    render(<ResultTable table={sample.results.tables.few} />);
    expect(texts(screen.getAllByRole("columnheader"))).toEqual(["Passage size, in characters", "Answers found", "Time to cut"]);
    expect(cells()).toEqual([["200", "74.1%", "1 min 35 s"], ["500", "86.4%", "42 s"], ["3,200", "70.0%", "not measured"]]);
  });

  const ways: Table = {
    title: "Ways",
    columns: [{ key: "way", label: "Way", unit: "text" }, { key: "size", label: "Size", unit: "bytes" }, { key: "kept", label: "Kept", unit: "text" }, { key: "found", label: "Found", unit: "share" }],
    rows: [{ way: "Signatures", size: 128, kept: "1024 bits", found: 0.648 }],
  };

  it("has what a name says more under it on a phone, in the place of a column", () => {
    render(<ResultTable table={ways} />);
    const [way, , kept] = screen.getAllByRole("cell");
    expect(way).toHaveTextContent("Signatures1,024 bits");
    expect(within(way).getByText("1,024 bits")).toHaveClass("sm:hidden");
    expect(kept).toHaveTextContent("1,024 bits");
    // Hidden there together with its heading, or every number would stand under another one's.
    expect(kept).toHaveClass("max-sm:hidden");
    expect(screen.getAllByRole("columnheader")[2]).toHaveClass("max-sm:hidden");
    expect(screen.getAllByRole("columnheader")[0]).toHaveTextContent("WayKept");
  });

  it("has measures that come in pairs in one column, the second under the first", () => {
    const columns: Table["columns"] = [
      { key: "sent", label: "Sent", unit: "count" },
      ...["200", "500"].flatMap((size) => [{ key: `found${size}`, label: `Found at ${size}`, unit: "share" }, { key: `chars${size}`, label: `Characters at ${size}`, unit: "chars" }] as const),
    ];
    render(<ResultTable table={{ title: "Pairs", columns, rows: [{ sent: 1, found200: 0.093, chars200: 175, found500: 0.197, chars500: 1415 }] }} />);
    expect(texts(screen.getAllByRole("columnheader"))).toEqual(["Sent", "Found at 200Characters at 200", "Found at 500Characters at 500"]);
    expect(cells()).toEqual([["1", "9.3%175", "19.7%1,415"]]);
  });

  it("fails where a number is missing, and leaves no cell empty without a word", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const [{ found: _, ...row }] = ways.rows;
    expect(() => render(<ResultTable table={{ ...ways, rows: [row] }} />)).toThrow("The table “Ways” has no “found” in row 1.");
    quiet.mockRestore();
  });

  it("is closed until someone opens it where it is long, and says how long it is", () => {
    const table = sample.results.tables.few;
    const long = { ...table, rows: Array.from({ length: 11 }, () => table.rows[0]) };
    const { container } = render(<PostPage post={{ ...sample, results: { ...sample.results, tables: { ...sample.results.tables, few: long } } }} />);
    const [folded, ...others] = container.querySelectorAll("figure > details");
    expect(others).toEqual([]);
    expect(folded).not.toHaveAttribute("open");
    expect(folded.querySelector("summary")).toHaveTextContent("Table 1. Three sizesA table of 11 rows.");
    expect(folded.closest("figure")).toBe(screen.getByRole("figure", { name: "Three sizes" }));
  });
});
