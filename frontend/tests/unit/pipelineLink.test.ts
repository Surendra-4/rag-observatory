import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULTS, STAGES, type Setting } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { linkTo, packed, pipelineIn, typedIn, withoutTyped } from "@/lib/pipelines/link";
import { withValue } from "@/lib/pipelines/pipeline";

const CASES = JSON.parse(readFileSync(resolve(__dirname, "../setup/pipelineLinks.json"), "utf8")) as { whole: object[]; damaged: unknown[] };

/** A link as somebody writes it by hand. */
const by = (text: string, version = "1") => `#${version}.${Buffer.from(text, "utf8").toString("base64url")}`;
const byHand = (body: unknown) => by(JSON.stringify(body));
const heldBy = (link: string) => JSON.parse(Buffer.from(link.split("#1.")[1], "base64url").toString("utf8")) as Record<string, unknown>;

// ---- What a stranger writes ---- //

describe("where a link leads", () => {
  it("is this site, also in a build that was told no address", () => {
    expect(linkTo(DEFAULTS)).toMatch(/^https:\/\/ragobservatory\.com\/p#1\./);
  });
});

describe("what stands behind the # is a stranger's", () => {
  it.each(CASES.damaged.map((body) => [JSON.stringify(body), body]))("does not open %s", (_, body) => {
    expect(pipelineIn(byHand(body))).toBeNull();
  });

  it.each([
    ["nothing", ""], ["the # alone", "#"], ["no version", "#abc"], ["words", "#passages"], ["no letters of a link", "#1.<script>alert(1)</script>"],
    ["a line break", "#1.e30\n"], ["more behind it", "#1.e30&x=1"], ["a wrong version", by("{}", "2")], ["a version that is none", by("{}", "01")],
    ["no JSON", by("{")], ["half a letter", `#1.${Buffer.from([0x22, 0xc3, 0x22]).toString("base64url")}`], ["half a character", by('{"answer":{"add":"\\ud83d"}}')],
    ["a number without an end", by('{"answer":{"temperature":1e999}}')], ["not a number", by('{"answer":{"temperature":NaN}}')],
    ["a list in a list in a list", by("[".repeat(20_000))], ["a very long one", `#1.${"A".repeat(200_000)}`],
    ["a very long text", byHand({ answer: { add: "a".repeat(501) } })],
    ["very many abbreviations", byHand({ question: { abbreviations: Object.fromEntries(Array.from({ length: 101 }, (_, n) => [`a${n}`, "b"])) } })],
  ])("does not open %s", (_, hash) => {
    expect(pipelineIn(hash)).toBeNull();
  });

  it("opens nothing that names a file or a day: no link made here has one", () => {
    expect(pipelineIn(byHand({ searching: { only: { documents: ["doc_1"] } } }))).toBeNull();
    expect(pipelineIn(byHand({ searching: { only: { added_after: 1_700_000_000 } } }))).toBeNull();
  });

  it("opens no kind of file that there is none of", () => {
    for (const kind of ["constructor", "__proto__", "exe"]) expect(pipelineIn(byHand({ searching: { only: { kinds: [kind] } } }))).toBeNull();
  });

  it("changes nothing of any other object", () => {
    expect(pipelineIn(by('{"__proto__":{"polluted":1}}'))).toBeNull();
    const opened = pipelineIn(by('{"question":{"abbreviations":{"__proto__":"a word"}}}'))!;
    expect(Object.entries(opened.question.abbreviations)).toEqual([["__proto__", "a word"]]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(opened.question)).toBe(Object.prototype);
  });

  it("gives nothing of its own objects away to be changed", () => {
    const opened = pipelineIn(byHand({}))!;
    opened.cleaning.hide.push("email");
    opened.searching.only.labels.push("mine");
    expect(DEFAULTS.cleaning.hide).toEqual([]);
    expect(pipelineIn(byHand({}))).toEqual(DEFAULTS);
  });
});

// ---- What the site writes ---- //

const all = STAGES.flatMap(({ settings }) => settings);

/** Numbers that are the same each time. */
function dice(seed: number) {
  let n = seed;
  return () => { n = (n * 1_103_515_245 + 12_345) % 2_147_483_648; return n / 2_147_483_648; };
}
const TEXTS = ["Answer in German.", "\"quoted\" and 'so'", "<b>bold</b>", "a\nb", "ünïcödé 字 🙂", "../../x", "%00", "#1.e30", "&amp;"];

function valueFor(setting: Setting, roll: () => number): unknown {
  const some = <T,>(from: readonly T[]) => from[Math.floor(roll() * from.length)];
  const { least = 1, most = 2_000_000_000 } = setting;
  if (setting.can_be_off && roll() < 0.3) return null;
  switch (setting.kind) {
    case "switch": return roll() < 0.5;
    case "whole": return least + Math.floor(roll() * (most - least + 1));
    case "number": return Math.round((least + roll() * ((setting.most ?? 5) - least)) * 1000) / 1000;
    case "choice": return some(setting.choices!);
    case "list": return [...new Set([0, 1].slice(Math.floor(roll() * 3)).map(() => some(setting.choices ?? (setting.id.endsWith("kinds") ? ["pdf", "text"] : TEXTS))))];
    case "pairs": return Object.fromEntries([some(TEXTS), some(TEXTS)].map((short) => [short, some(TEXTS)]));
    case "part": return roll() < 0.5 ? null : { size: 1500, swap: "most" };
    case "text": return some(TEXTS);
  }
}

function anyPipeline(roll: () => number): Pipeline {
  let pipeline = structuredClone(DEFAULTS);
  for (const setting of all) {
    if (setting.id.startsWith("cutting.large.") && pipeline.cutting.large === null) continue;
    if (roll() < 0.45) pipeline = withValue(pipeline, setting.id, valueFor(setting, roll));
  }
  return pipeline;
}

/** Without what no link has. */
const asInALink = (pipeline: Pipeline) => withValue(withValue(pipeline, "searching.only.documents", []), "searching.only.added_after", null);

describe("a link holds the pipeline itself", () => {
  it("comes back as it was, for a hundred at random", () => {
    const roll = dice(25);
    for (let n = 0; n < 100; n++) {
      const pipeline = anyPipeline(roll);
      expect(pipelineIn(`#${packed(pipeline)}`)).toEqual(asInALink(pipeline));
    }
  });

  it.each(CASES.whole.map((body) => [JSON.stringify(body), body]))("opens %s", (_, body) => {
    const opened = pipelineIn(byHand(body));
    expect(opened).not.toBeNull();
    expect(pipelineIn(`#${packed(opened!)}`)).toEqual(opened);
  });

  it("holds only what differs from the site's own", () => {
    expect(heldBy(linkTo(DEFAULTS))).toEqual({});
    expect(heldBy(linkTo(withValue(DEFAULTS, "cutting.size", 800)))).toEqual({ cutting: { size: 800 } });
    // Turned on as it stands by default, it still differs: off is the default.
    expect(heldBy(linkTo(withValue(DEFAULTS, "cutting.large", { size: 1500, swap: "most" })))).toEqual({ cutting: { large: {} } });
  });

  it("stands behind the #, which no browser sends", () => {
    const link = new URL(linkTo(withValue(DEFAULTS, "answer.add", "Be short.")));
    expect([link.pathname, link.search]).toEqual(["/p", ""]);
    expect(link.hash).toMatch(/^#1\.[A-Za-z0-9_-]+$/);
  });

  it("never has a file or a day in it, whatever it is given", () => {
    const only = { documents: ["doc_of_mine"], kinds: ["pdf"], labels: [], added_after: 1_700_000_000, names_year: 2024 };
    expect(heldBy(linkTo({ ...DEFAULTS, searching: { ...DEFAULTS.searching, only } }))).toEqual({ searching: { only: { kinds: ["pdf"], names_year: 2024 } } });
  });

  it("says what a person typed, and leaves it out", () => {
    let pipeline = withValue(DEFAULTS, "answer.add", "Be short.");
    pipeline = withValue(pipeline, "question.abbreviations", { PTO: "paid time off" });
    pipeline = withValue(pipeline, "searching.only.documents", ["doc_1"]);
    pipeline = withValue(pipeline, "cutting.size", 800);
    expect(typedIn(pipeline).map(({ id }) => id)).toEqual(["question.abbreviations", "searching.only.documents", "answer.add"]);
    expect(typedIn(DEFAULTS)).toEqual([]);
    expect(withoutTyped(pipeline)).toEqual(withValue(DEFAULTS, "cutting.size", 800));
  });
});
