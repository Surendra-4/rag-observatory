import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PostPage } from "@/components/findings/PostPage";
import { POSTS } from "@/content/findings";
import { postMarkdown } from "@/lib/seo/markdown";
import { MAKER, absolute } from "@/lib/site";
import { post as sample } from "../../setup/samplePost";
import { bare, lines, tables, words } from "./reading";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous" }) }));

/** The page as a visitor has it, with the table of every line chart open in the place of the chart. */
function shown(post: (typeof POSTS)[number]) {
  render(<PostPage post={post} />);
  for (const opens of screen.queryAllByText("Show as a table", { selector: "summary" })) {
    const table = opens.closest("details")!;
    table.open = true;
    table.nextElementSibling!.remove(); // the chart, which is not shown then
  }
  const article = document.querySelector("article")!;
  return { article, figures: [...article.querySelectorAll("figure")] };
}

/** The rows of a figure, each as its words in a row. What a table repeats for a phone is left out. */
function rowsOf(figure: Element): string[] {
  const copy = figure.cloneNode(true) as Element;
  for (const repeated of copy.querySelectorAll("tbody .sm\\:hidden, [aria-hidden]")) repeated.remove();
  return [...copy.querySelectorAll("tbody tr")].map((row) => bare(row.textContent!).replace("bydefault", ""));
}

// The sample has every kind of block, and the awkward cases.
describe.each([...POSTS, sample])("the Markdown of $slug", (post) => {
  const markdown = postMarkdown(post);

  it("begins with the title, whose it is, its day and the address of its page", () => {
    expect(markdown.split("\n\n").slice(0, 3)).toEqual([
      expect.stringMatching(/^# [^#{}]+$/), expect.stringMatching(/^By .+, \d+ \w+ \d{4}\. About .+\.$/), `The page: ${absolute(`/findings/${post.slug}`)}`,
    ]);
    expect(markdown).toContain(`\nBy [${MAKER.name}](${absolute(MAKER.page)}), `);
  });

  it("says nothing that the page does not say", () => {
    const page = bare(shown(post).article.textContent!);
    // The number of a chart stands under it on the page, and its name above it.
    const said = lines(markdown).filter((line) => !/^(?:By |The page: )/.test(line)).map((line) => bare(words(line).replace(/^Figure \d+\. /, "")));
    expect(said.filter((line) => !page.includes(line))).toEqual([]);
  });

  it("leaves nothing out that the page says", () => {
    const { article } = shown(post);
    const all = bare(markdown.split("\n").map(words).join("\n"));
    const said = [...article.querySelectorAll("h1, h2, h3, p, li, dt, dd, figcaption > *")].filter((one) => !one.closest("table, ol:has(svg), .sr-only, details:not([open]) > summary") && !one.closest("[role=status]"));
    const missing = said.map((one) => one.textContent!.replace(/^Figure \d+\. /, "")).filter((text) => !all.includes(bare(text)));
    expect(missing).toEqual([]);
  });

  it("has every number of every chart and table as the page prints it, row by row", () => {
    const { figures } = shown(post);
    const written = tables(markdown);
    expect(written).toHaveLength(figures.length);
    figures.forEach((figure, i) => {
      const [head, ...rows] = written[i];
      // Where the lines of a chart share no values, each row names its line, here with its usual term.
      const named = (cell: string, column: number) => (head[column] === "Line" ? cell.replace(/ \([^()]+\)$/, "") : cell);
      if (figure.querySelector("table")) return expect(rows.map((row) => bare(row.map(named).join("")).replace("bydefault", ""))).toEqual(rowsOf(figure));
      // Bars: a row for each, and a column for each set of files that has a list of its own.
      const lists = [...figure.querySelectorAll("ol")].map((list) => [...list.children].map((bar) => bare(bar.textContent!)));
      expect(lists.length).toBeGreaterThan(0);
      lists.forEach((bars, set) => expect(rows.filter((row) => row[set + 1] !== "not measured").map((row) => bare(row[0] + row[set + 1]))).toEqual(bars));
    });
  });
});
