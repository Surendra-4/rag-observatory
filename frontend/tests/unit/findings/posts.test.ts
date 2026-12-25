import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { POSTS } from "@/content/findings";
import { post as sample } from "../../setup/samplePost";
import { problemsIn } from "@/lib/findings/check";
import { dayInWords, newestFirst } from "@/lib/findings/posts";
import type { Post } from "@/lib/findings/types";
import { GLOSSARY } from "@/lib/learn/glossary";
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
    expect(named).toEqual(expect.arrayContaining(["Show the steps", "Try another cut", "Passages only", "Benchmark", "Compare them"]));
    // The names of steps, indexes and settings reach the rooms from the glossary.
    const ours: string[] = Object.values(GLOSSARY).map(({ name }) => name);
    expect(calledNowhere(named.filter((name) => !ours.includes(name)), codeIn("src/components"))).toEqual([]);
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
