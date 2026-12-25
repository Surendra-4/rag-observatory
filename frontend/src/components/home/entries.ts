/** Three of the experiments, as the home page tells them: the result in a line or two, and the one chart that shows it. */

import { post as chunkSize } from "@/content/findings/chunk-size";
import { post as howManyPassages } from "@/content/findings/how-many-passages";
import { post as whichIndex } from "@/content/findings/which-index";
import type { Post, Series, Text } from "@/lib/findings/types";
import { print } from "@/lib/findings/units";
import type { SmallChart } from "./SmallChart";

export interface Entry {
  post: Post;
  /** Quotes its numbers from the results of the post, as the post does. */
  result: Text;
  chart: Parameters<typeof SmallChart>[0];
}

/** One line of a sweep, by its name. A chart without its line would show nothing, so it is an error. */
function lineOf({ slug, results }: Post, sweep: string, name: string): Series["points"] {
  const line = results.sweeps[sweep]?.series.find((one) => one.name === name);
  if (!line) throw new Error(`The results of “${slug}” have no line “${name}” in “${sweep}”.`);
  return line.points;
}

function at(points: Series["points"], x: number): Series["points"][number] {
  const point = points.find((one) => one.x === x);
  if (!point) throw new Error(`There is no point at ${x}.`);
  return point;
}

const share = (value: number) => print(value, "share");
const ms = (value: number) => print(value, "ms");
const count = (value: number) => print(value, "count");

function sizes(): Entry {
  const points = lineOf(chunkSize, "papers_in_a_prompt", "Prompt of 3,000");
  const [best, last] = [at(points, 500), at(points, 3000)];
  return {
    post: chunkSize,
    result:
      "About {default_size:chars}. In a prompt of {prompt_of_3000:chars}, passages of that size held the answer to {papers_in_3000_chars_merged_size_500:share} of my questions about research papers, " +
      "and passages of {largest_size:count} to {papers_in_3000_chars_merged_size_3000:share}.",
    chart: {
      label: `Questions answered from a prompt of 3,000 characters: ${points.map(({ x, y }) => `${share(y)} with passages of ${count(x)}`).join(", ")}.`,
      caption: "Questions answered, by passage size in characters",
      x: { from: 200, to: 3000, log: true }, y: { from: 0, to: 0.7 },
      ticks: [{ at: 200, text: "200" }, { at: best.x, text: count(best.x), marked: true }, { at: last.x, text: count(last.x) }],
      lines: [{ points }],
      notes: [{ ...best, text: share(best.y), side: "above", marked: true }, { ...last, text: share(last.y), side: "after" }],
    },
  };
}

function howMany(): Entry {
  const papers = lineOf(howManyPassages, "papers_by_passages", "Passages of 500");
  const articles = lineOf(howManyPassages, "wikipedia_by_passages", "Passages of 500");
  const [few, most] = [at(papers, 3), papers[papers.length - 1]];
  const ends = articles[articles.length - 1];
  return {
    post: howManyPassages,
    result:
      "Three held the answer to {wikipedia_answered_with_3_size_500:share} of the questions about Wikipedia articles, but only to {papers_answered_with_3_size_500:share} of those about research papers. " +
      "There, ten held {papers_answered_with_10_size_500:share}.",
    chart: {
      label: `Questions with the answer in the prompt. Research papers: ${share(few.y)} with 3 passages, ${share(most.y)} with ${count(most.x)}. Wikipedia articles: ${share(at(articles, 3).y)} with 3, ${share(ends.y)} with ${count(ends.x)}.`,
      caption: "Questions answered, by passages handed over",
      x: { from: 1, to: 20 }, y: { from: 0, to: 1 },
      ticks: [{ at: 1, text: "1" }, { at: 3, text: "3", marked: true }, { at: 10, text: "10" }, { at: 20, text: "20" }],
      lines: [
        { points: articles, quiet: true, name: { text: "Articles", ...at(articles, 10), side: "above" } },
        { points: papers, name: { text: "Papers", ...at(papers, 12), side: "below" } },
      ],
      notes: [{ ...few, text: share(few.y), side: "under", marked: true }, { ...ends, text: share(ends.y), side: "above" }, { ...most, text: share(most.y), side: "after" }],
    },
  };
}

function index(): Entry {
  const scan = lineOf(whichIndex, "sizes", "Exact scan");
  const graph = lineOf(whichIndex, "sizes", "Graph + compressed");
  const [first, slow, fast] = [scan[0], scan[scan.length - 1], graph[graph.length - 1]];
  return {
    post: whichIndex,
    result:
      "Probably none, with fewer than about {passes_slow:count} passages. Among {most:count}, a graph over compressed vectors found {enough:share} of the true nearest ten {best_times:times} as fast as comparing them all.",
    chart: {
      label: `Time for a question among ${count(slow.x)} passages: ${ms(slow.y)} for the exact scan, ${ms(fast.y)} for the graph over compressed vectors. Among ${count(first.x)} they take about the same.`,
      caption: "Time for a question, by number of passages",
      x: { from: first.x, to: slow.x, log: true }, y: { from: 0.05, to: slow.y, log: true },
      ticks: [{ at: first.x, text: count(first.x) }, { at: slow.x, text: count(slow.x) }],
      lines: [
        { points: scan, quiet: true, name: { text: "Exact scan", ...at(scan, 10000), side: "before" } },
        { points: graph, name: { text: "Graph", ...at(graph, 10000), side: "below" } },
      ],
      notes: [{ ...slow, text: ms(slow.y), side: "after" }, { ...fast, text: ms(fast.y), side: "after", marked: true }],
    },
  };
}

export const JOURNAL: readonly Entry[] = [sizes(), howMany(), index()];
