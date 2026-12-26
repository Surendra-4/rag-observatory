import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS, METRICS, STAGES } from "@/content/pipelines";
import { budgetApi, evaluateApi, pipelinesApi } from "@/lib/api";
import type { Pipeline } from "@/lib/api/pipelines";

import { exportRun, readPipelineFile } from "@/lib/pipelines/exporting";
import { standInForFetch } from "./studyServer";

/** Written out by hand, so that the compiler holds the type against it. The next test holds it against the server's own. */
const DEFAULT: Pipeline = {
  version: 1,
  cleaning: { tidy: false, repeated_lines: null, column_names: false, hide: [] },
  cutting: { by: "sentences", size: 500, overlap: 50, deepest_heading: 3, jump: 95, large: null },
  vectors: { model: "all-MiniLM-L6-v2", in_front: [] },
  copies: { exact: false, near: null },
  question: { follow_up_turns: 4, clean_up: false, abbreviations: {}, wordings: 0, imagined: 0, wider: false, parts: 0, route: "off" },
  searching: {
    by: "both", shortlist: 10, merge: "place", constant: 60, meaning_weight: 0.5, scale: "range", k1: 1.5, b: 0.75,
    only: { documents: [], kinds: [], labels: [], added_after: null, names_year: null },
  },
  second_reading: { by: "off", reads: 10 },
  sent: { count: 3, characters: null, nothing_below: null, variety: null, variety_among: 20, neighbours: 0, order: "best_first" },
  answer: { strict: true, say_where_from: false, add: "", temperature: 0.7, max_tokens: 512 },
  steps: { mode: "straight", files: 3, hops: 1, good_enough: 0, rounds: 2 },
};

afterEach(() => vi.unstubAllGlobals());

describe("the options that the site knows of without a server", () => {
  it("start from the pipeline that the site's own type describes", () => {
    expect(DEFAULTS).toEqual(DEFAULT);
  });

  it("name for each choice a setting that is there", () => {
    const settings = new Set(STAGES.flatMap((stage) => stage.settings.map(({ id }) => id)));
    for (const option of STAGES.flatMap((stage) => stage.options)) {
      if (option.when) expect(settings).toContain(option.when.setting);
      for (const id of option.reads) expect(settings).toContain(id);
    }
  });

  it("are of the kinds that the types here know", () => {
    const kinds = (key: "kind" | "hosted" | "how", of: object[]) => [...new Set(of.map((one) => (one as Record<string, string>)[key]))].sort();
    const all = STAGES.flatMap(({ options }) => options);
    expect(kinds("kind", STAGES.flatMap(({ settings }) => settings))).toEqual(["choice", "list", "number", "pairs", "part", "switch", "text", "whole"]);
    expect(kinds("hosted", all)).toEqual(["no", "small", "yes"]);
    expect(kinds("how", all.flatMap(({ when }) => when ?? []))).toEqual(["equals", "has", "other", "set"]);
    expect(kinds("kind", [...METRICS])).toEqual(["answer", "cost", "judged", "search"]);
  });
});

it("every call goes to a route that the server has", async () => {
  const sent = standInForFetch(() => ({ entry: {} }));
  const { getPipelines, savePipeline, changePipeline, deletePipeline, checkPipeline, makePassages, tryCut, getCopies, exportPipeline } = pipelinesApi;
  await Promise.all([
    getPipelines(), savePipeline({ name: "Mine", pipeline: {} }), changePipeline("p", { rev: 1, in_use: true }), deletePipeline("p"), checkPipeline({ sent: { count: 5 } }),
    makePassages("p"), tryCut({ text: "x" }), getCopies(), exportPipeline("p", "langchain", "without"), budgetApi.getBudget(),
    evaluateApi.getTestSets(), evaluateApi.getTestSet("t"), evaluateApi.saveTestSet({ name: "T", questions: [] }), evaluateApi.changeTestSet("t", { rev: 1, name: "T", questions: [] }),
    evaluateApi.deleteTestSet("t"), evaluateApi.importQuestions("t", { form: "csv", text: "" }), evaluateApi.suggestQuestions("t"), evaluateApi.findQuote("d", "words"),
    evaluateApi.getRuns(), evaluateApi.getRun("r"), evaluateApi.startRun({ test_set: "t", pipeline: null, metrics: ["recall"] }), evaluateApi.goOn("r"), evaluateApi.deleteRun("r"),
    evaluateApi.compareRuns("a", "b"), readPipelineFile("{}"), exportRun("r", "csv"), evaluateApi.checkRun({ test_set: "t", pipeline: null, metrics: ["recall"] }),
  ]);
  const asked = sent.map(({ method, path }) => `${method} ${path.replace(/\?.*/, "").replace(/\/(p|t|r)(?=\/|$)/, "/{}")}`);
  expect([...new Set(asked)].sort()).toEqual(["pipelines", "cut", "copies", "export", "budget", "test_sets", "evaluate"].flatMap(routesOf).sort());
});

/** The routes in one file of the server: "PUT /api/v1/pipelines/{}". */
function routesOf(name: string): string[] {
  const code = readFileSync(path.resolve(__dirname, `../../../src/api/routes/${name}.py`), "utf8");
  const prefix = code.match(/^router = APIRouter\(.*prefix="([^"]+)"/m)?.[1] ?? "";
  return Array.from(code.matchAll(/^@router\.(\w+)\(\s*"([^"]*)"/gm), ([, method, at]) => `${method.toUpperCase()} /api/v1${prefix}${at.replace(/\{\w+\}/g, "{}")}`);
}
