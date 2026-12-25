import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PostPage } from "@/components/findings/PostPage";
import { POSTS } from "@/content/findings";
import { plainText } from "@/lib/findings/text";
import type { Block, Post, Sweep } from "@/lib/findings/types";
import { headed, printerFor } from "@/lib/findings/units";
import { post as sample } from "../../setup/samplePost";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: false, status: "loading", user: null }) }));

const spaced = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** A post as the server sends it, and as whoever runs no scripts gets it. */
function served(post: Post): HTMLElement {
  const page = document.createElement("div");
  page.innerHTML = renderToStaticMarkup(<PostPage post={post} others={POSTS.slice(0, 3)} />);
  return page;
}

type Figured = Exclude<Block, { type: "p" | "list" | "note" | "try" }>;
const isFigured = (block: Block): block is Figured => ["sweep", "bars", "sets", "table"].includes(block.type);

/** Each point of a sweep as its table has to say it: the line it is on, and its two numbers as the page prints them. */
function pointsOf({ x, y, series, usual }: Sweep): string[][] {
  const across = printerFor(x.unit, [...series.flatMap(({ points }) => points.map((point) => point.x)), ...(usual === undefined ? [] : [usual])]);
  const up = printerFor(y.unit, series.flatMap(({ points }) => points.map((point) => point.y)));
  return series.flatMap(({ name, points }) => points.map((point) => [name, across(point.x), up(point.y)]));
}

/** The same out of a table: a column for each line, or a row for each point. */
function pointsIn(table: HTMLTableElement): string[][] {
  const [head, ...rows] = [...table.querySelectorAll("tr")].map((row) => [...row.children].map((cell) => spaced(cell.textContent)));
  if (head[0] === "Line") return rows;
  return rows.flatMap(([value, ...cells]) => cells.flatMap((cell, i) => (cell.endsWith("not tried") ? [] : [[head[i + 1], value.replace(/^by default/, ""), cell]])));
}

describe.each([...POSTS, sample].map((post) => [post.slug, post] as const))("the page of “%s” that the server sends", (_, post) => {
  const { sections, results } = post;
  const page = served(post);
  const figures = [...page.querySelectorAll("article figure")];
  const blocks = sections.flatMap((section) => section.blocks.filter(isFigured));

  it("has every figure in its place, with its caption", () => {
    expect(figures).toHaveLength(blocks.length);
    blocks.forEach(({ caption }, i) => { if (caption) expect(spaced(figures[i].textContent)).toContain(spaced(plainText(caption, results.facts))); });
  });

  it("has every number of every figure", () => {
    blocks.forEach((block, i) => {
      const said = spaced(figures[i].textContent);
      if (block.type === "sweep") {
        const sweep = results.sweeps[block.of];
        const table = figures[i].querySelector("details table") as HTMLTableElement;
        expect(said).toContain(headed(sweep.y.label, sweep.y.unit));
        expect(pointsIn(table).sort(), sweep.title).toEqual(pointsOf(sweep).sort());
      } else if (block.type === "table") {
        expect(figures[i].querySelectorAll("tbody tr"), said).toHaveLength(results.tables[block.of].rows.length);
      } else {
        for (const { y, bars } of block.type === "bars" ? [results.bars[block.of]] : block.of.map((one) => results.bars[one.bars])) {
          const show = printerFor(y.unit, bars.map(({ value }) => value));
          for (const { name, value } of bars) for (const words of [name, show(value)]) expect(said).toContain(words);
        }
      }
    });
  });

  it("has nothing that waits for scripts", () => {
    expect(page.querySelectorAll("[role=status], .waiting")).toHaveLength(0);
  });
});
