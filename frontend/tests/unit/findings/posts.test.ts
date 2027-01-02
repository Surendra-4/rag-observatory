import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SECTIONS, indexAnchor, stepAnchor } from "@/components/learn/anchors";
import { POSTS } from "@/content/findings";
import { post as sample } from "../../setup/samplePost";
import { problemsIn } from "@/lib/findings/check";
import { dayInWords, newestFirst, othersAfter } from "@/lib/findings/posts";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { EVERY_RECIPE } from "@/lib/lab/recipes";
import { MEASURED_HERE } from "@/lib/learn/findings";
import { GLOSSARY } from "@/lib/learn/glossary";
import { ANSWER_STEPS, FILE_STEPS } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { calledNowhere, codeIn } from "../../setup/appCode";

const FOLDER = path.resolve(__dirname, "../../../src/content/findings");
const REPOSITORY = path.resolve(__dirname, "../../../..");

describe("the posts that readers see", () => {
  it("quote every number from their results, and name charts that are there", () => {
    expect(POSTS.flatMap(problemsIn)).toEqual([]);
  });

  it("are all the posts there are, each in a file named by its slug", () => {
    const files = readdirSync(FOLDER).filter((name) => name.endsWith(".ts") && name !== "index.ts" && name !== "sample.ts");
    expect(POSTS.map(({ slug }) => `${slug}.ts`).sort()).toEqual(files.sort());
  });

  it("have their numbers from a results file, which a script of this repository wrote", () => {
    for (const { slug, results } of POSTS) {
      expect(JSON.parse(readFileSync(path.join(FOLDER, `${slug}.json`), "utf8")), slug).toEqual(results);
      expect(existsSync(path.join(REPOSITORY, results.made.script)), `${slug}: ${results.made.script}`).toBe(true);
    }
  });

  it("send a reader to nothing that the rooms do not have, and call it by its name there", () => {
    const named = POSTS.flatMap(({ sections }) => [...JSON.stringify(sections.find(({ id }) => id === "try")).matchAll(/\*([^*]+)\*/g)].map(([, name]) => name));
    expect(named).toEqual(expect.arrayContaining(["How this answer was made", "Try another cut", "Passages only", "Benchmark", "Compare them"]));
    // The names of steps, indexes and settings reach the rooms from the glossary.
    const ours: string[] = Object.values(GLOSSARY).map(({ name }) => name);
    expect(calledNowhere(named.filter((name) => !ours.includes(name)), codeIn("src/components"))).toEqual([]);
  });

  it("say in a search result what is in them, in the room there is", () => {
    for (const { slug, head, results: { facts } } of POSTS) {
      const [title, description] = [head!.title, head!.description].map((text) => plainText(text, facts));
      expect(title.length, `${slug}: ${title}`).toBeLessThanOrEqual(50);
      expect(description.length, `${slug}: ${description}`).toBeGreaterThanOrEqual(130);
      expect(description.length, `${slug}: ${description}`).toBeLessThanOrEqual(160);
    }
  });

  it("lead on to two or three places that are there: of the guide, and other posts", () => {
    const guide = [...SECTIONS.map(({ id }) => id), "indexes", ...[...FILE_STEPS, ...ANSWER_STEPS].map(stepAnchor), ...EVERY_RECIPE.map(({ kind }) => indexAnchor(kind))].map(learnHref);
    for (const { slug, next = [] } of POSTS) {
      const others = POSTS.filter((post) => post.slug !== slug).map((post) => `/findings/${post.slug}`);
      const ways = next.map(({ href }) => href);
      expect([2, 3], slug).toContain(new Set(ways).size);
      expect(ways.filter((href) => ![...guide, ...others].includes(href)), slug).toEqual([]);
      expect([guide, others].map((some) => ways.some((href) => some.includes(href))), slug).toEqual([true, true]);
    }
  });

  it("lead at their end to every other post, and to none twice", () => {
    for (const post of POSTS) {
      const ways = [...(post.next ?? []).map(({ href }) => href), ...othersAfter(post, POSTS).map(({ slug }) => `/findings/${slug}`)].filter((href) => href.startsWith("/findings/"));
      expect([...ways].sort(), post.slug).toEqual(POSTS.filter((other) => other !== post).map(({ slug }) => `/findings/${slug}`).sort());
    }
  });

  it("explain their words where these first stand: each leads to the glossary, RAG first", () => {
    for (const { slug, sections } of POSTS) {
      const linked = [...JSON.stringify(sections).matchAll(/\]\(([\w-]+)\)/g)].map(([, id]) => id);
      expect(linked[0], slug).toBe("rag");
      expect(linked.length, slug).toBeGreaterThan(4);
    }
  });

  it("say in a heading what came out, in a line that the contents have room for", () => {
    for (const { slug, sections, results: { facts } } of POSTS) {
      const title = plainText(sections.find(({ id }) => id === "result")!.title, facts);
      expect(title, slug).toMatch(/^What came out: [^.]{20,70}$/);
    }
  });

  it("are each linked from the guide, where the thing is taught that they measured", () => {
    const linked = Object.values(MEASURED_HERE).flat().map(({ href }) => href);
    expect([...new Set(linked)].sort()).toEqual(POSTS.map(({ slug }) => `/findings/${slug}`).sort());
  });

  it("do not include the sample, whose numbers are invented", () => {
    expect(POSTS.map(({ slug }) => slug)).not.toContain(sample.slug);
    expect(sample.title).toMatch(/^Sample/);
  });
});

it("holds the sample to the same rules", () => {
  expect(problemsIn(sample)).toEqual([]);
});

describe("days", () => {
  const on = (slug: string, date: string): Post => ({ ...sample, slug, date });

  it("put the newest post first, and leave two of the same day as they were", () => {
    const posts = [on("a", "2026-12-23"), on("b", "2026-12-24"), on("c", "2026-12-24"), on("d", "2027-01-02")];
    expect(newestFirst(posts).map(({ slug }) => slug)).toEqual(["d", "b", "c", "a"]);
  });

  it("are read out in words", () => {
    expect(dayInWords("2026-12-04")).toBe("4 December 2026");
  });

  it("are not printed where there is no such day", () => {
    expect(() => dayInWords("2026-02-30")).toThrow("2026-02-30");
    expect(() => dayInWords("yesterday")).toThrow("yesterday");
  });
});
