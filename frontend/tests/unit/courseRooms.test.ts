import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PARTS } from "@/components/evaluate/RoomPart";
import { courseFor } from "@/content/course";
import { METRICS, STAGES } from "@/content/pipelines";
import { AT_FIRST, GROUPS, METRIC_WORDS, toldIn } from "@/lib/evaluate/words";
import { chapterPath } from "@/lib/learn/addresses";
import { plainly, readSaid, type Chapter } from "@/lib/learn/course";
import { GLOSSARY } from "@/lib/learn/glossary";
import { toTheCourse } from "@/lib/learn/inTheCourse";
import { NOTHING_EVALUATED, NOT_YET, isOfRooms, partHref, stageHref } from "@/lib/learn/rooms";
import { IN_BUILD, STEPS, STEP_LIMITS, stepsFor, type StepId } from "@/lib/learn/steps";
import { optionOf, settingOf } from "@/lib/pipelines/pipeline";
import { OPTION_WORDS, SETTING_WORDS, STAGE_WORDS } from "@/lib/pipelines/words";
import { calledNowhere, codeIn, namedIn } from "../setup/appCode";
import { textsOf } from "./courseTexts";

/** The rooms Build and Evaluate, as the chapters tell of them: on a site that has them, on one that has none, and on one that does not know its server. */
const [WITH, WITHOUT, UNKNOWN] = [courseFor(true), courseFor(false), courseFor(null)];
const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");
const component = (file: string) => readFileSync(path.resolve(__dirname, "../../src/components", file), "utf8");

/** What a chapter says with the rooms and not without them: each text with those of the chapter that it is held against. */
const NEW = WITH.flatMap((chapter, i) => { const before = textsOf(WITHOUT[i]); return textsOf(chapter).filter((text) => !before.includes(text)).map((text) => ({ slug: chapter.slug, text, before: before.join("\n") })); });
const sentencesOf = (text: string) => text.split(/(?<=[.?]) (?=[\p{Lu}“[*])/u);
const linksOf = (chapter: Chapter) => [...textsOf(chapter).flatMap((text) => readSaid(text).flatMap((said) => (said.type === "link" ? [said.href] : []))), ..."href" in chapter.tryIt ? [chapter.tryIt.href] : []];
/** The rooms named as such. "Build, buy or extend" is something else. */
const NAMED = /\b(?:In|from|of|and|Then|that) (?:Build|Evaluate)\b|\b(?:Build|Evaluate) (?:has|counts|measures|reads|writes)\b|\bEvaluate,/;

describe("a site without the rooms", () => {
  it("names none of them and leads to none, not in a chapter and not in a step", () => {
    for (const chapter of WITHOUT) {
      expect(linksOf(chapter).filter(isOfRooms), chapter.slug).toEqual([]);
      expect(textsOf(chapter).filter((text) => NAMED.test(text)), chapter.slug).toEqual([]);
      expect([chapter.build, chapter.evaluate]).toEqual([undefined, undefined]);
    }
    expect(JSON.stringify(stepsFor(false))).not.toMatch(/\bBuild\b|\bEvaluate\b|\bpipelines?\b/);
    expect(STEPS).toBe(stepsFor(false));
  });

  it("is what one says too that does not know its server, but for the two lines that wait for the server’s word", () => {
    expect(UNKNOWN.map(({ build: _, evaluate: __, ...chapter }) => chapter)).toEqual(WITHOUT);
    expect(UNKNOWN.filter(({ build, evaluate }) => build || evaluate).length).toBeGreaterThan(10);
  });
});

describe("a site with the rooms", () => {
  /** Every way into a room, as the author wrote it. */
  const ways = WITH.flatMap((chapter) => textsOf(chapter).flatMap((text) => Array.from(text.matchAll(/\[([^\]]+)\]\((build|measure|evaluate):([^)]+)\)/g), ([, label, kind, id]) => ({ slug: chapter.slug, label, kind, id }))));

  it("leads to a stage, a metric or a part of a room by the name that it has there", () => {
    const names: Readonly<Record<string, (id: string) => readonly (string | undefined)[]>> = {
      build: (id) => [STAGE_WORDS[id]?.name], measure: (id) => [METRIC_WORDS[id]?.name], evaluate: (id) => { const part = PARTS.find((one) => one.id === id); return part ? [part.title, "Evaluate"] : []; },
    };
    expect(ways.length).toBeGreaterThan(60);
    expect(ways.filter(({ label, kind, id }) => !names[kind](id).includes(label))).toEqual([]);
    const places = ["/build", "/evaluate", ...STAGES.map(({ id }) => stageHref(id)), ...PARTS.map(({ id }) => partHref(id))];
    expect(WITH.flatMap(linksOf).filter(isOfRooms).filter((href) => !places.includes(href))).toEqual([]);
  });

  it("refuses the way to a stage or a metric that there is not", () => {
    for (const to of ["build:third_reading", "measure:beauty"]) expect(() => readSaid(`[there](${to})`)).toThrow();
  });

  it("opens in Build the stage that the address names, and in Evaluate has a part for each address", () => {
    expect(component("build/Stages.tsx")).toMatch(/AT_FIRST = \{ stage: "" \}[\s\S]*useInAddress\(AT_FIRST\)/);
    expect(stageHref("sent")).toBe("/build?stage=sent");
    expect(component("evaluate/RoomPart.tsx")).toContain("<section id={id}");
  });

  it("leads to every stage of Build, from the place that the stage leads to among others", () => {
    expect(new Set(ways.filter(({ kind }) => kind === "build").map(({ id }) => id))).toEqual(new Set(STAGES.map(({ id }) => id)));
    for (const { id } of STAGES) {
      const { slug, section } = STAGE_WORDS[id].chapter;
      const chapter = WITH.find((one) => one.slug === slug)!;
      const place = section ? { ...chapter, line: "", sections: chapter.sections.filter((one) => one.id === section.id), leavesOut: [], tryIt: { experiments: [] }, measured: { by: [], not: "" } } : chapter;
      expect(textsOf(place).some((text) => text.includes(`(build:${id})`)), `${id}: ${slug}`).toBe(true);
    }
  });

  it("calls an option, a setting and what there is to press as the rooms do, and says at which stage an option is", () => {
    const own = [...Object.values(OPTION_WORDS), ...Object.values(STAGE_WORDS), ...Object.values(METRIC_WORDS)].map(({ name }) => name).concat(Object.values(SETTING_WORDS).map(({ label }) => label));
    const code = codeIn("src/components") + codeIn("src/lib/pipelines") + codeIn("src/lib/evaluate");
    for (const { slug, text, before } of NEW) {
      const named = namedIn([text]).filter((name) => !before.includes(`“${name}”`));
      expect(calledNowhere(named.filter((name) => !own.includes(name)), code), slug).toEqual([]);
      for (const name of named) {
        const stages = STAGES.filter(({ options }) => options.some(({ id }) => OPTION_WORDS[id].name === name));
        if (stages.length) expect(stages.some(({ id }) => text.includes(`(build:${id})`) || text.includes(`“${STAGE_WORDS[id].name}”`)), `${slug}: ${name}`).toBe(true);
      }
    }
  });

  it("names a room in whatever it says otherwise there, or what the site does while nobody chooses", () => {
    expect(NEW.length).toBeGreaterThan(70);
    expect(NEW.filter(({ text }) => !/\b(?:Build|Evaluate)\b|[Aa]s the site does it|that the site uses|while you choose nothing else|which words, or that it has enough/.test(plainly(text))).map(({ slug, text }) => `${slug}: ${text}`)).toEqual([]);
  });

  it("claims nothing of how well a choice works, and says in every such chapter that none was measured", () => {
    const added = NEW.flatMap(({ slug, text, before }) => sentencesOf(text).filter((sentence) => !before.includes(sentence)).map((sentence) => `${slug}: ${sentence}`));
    expect(added.filter((sentence) => /\b(?:better|best (?:way|choice|for)|faster|fastest|quicker|more accurate|improves?|recommended|perfect|works? well)\b/i.test(sentence))).toEqual([]);
    for (const chapter of WITH) if (linksOf(chapter).some(isOfRooms)) expect(chapter.measured.not, chapter.slug).toMatch(/measured here/);
    expect(WITH.filter(({ measured }) => [NOT_YET, NOTHING_EVALUATED].some((said) => measured.not.endsWith(said))).map(({ slug }) => slug)).toEqual(WITH.map(({ slug }) => slug as string).filter((slug) => !["vector-indexes", "advanced-rag"].includes(slug)));
  });

  it("leads on to a room to try it, where the very thing can be tried there", () => {
    const to = Object.fromEntries(WITH.flatMap(({ slug, tryIt }) => ("href" in tryIt ? [[slug, tryIt.href]] : [])));
    expect(to).toEqual({
      "what-is-rag": "/build", ingestion: stageHref("cleaning"), chunking: stageHref("cutting"), embeddings: "/indexes", search: stageHref("searching"), "query-rewriting": stageHref("question"),
      reranking: stageHref("second_reading"), answers: "/ask", "retrieval-metrics": partHref("test-questions"), "rag-evaluation": partHref("measure"), "advanced-rag": stageHref("steps"), "production-rag": "/ask",
    });
    // Build has a trial at each of these stages.
    for (const { slug, tryIt } of WITH) for (const { id } of STAGES) if ("href" in tryIt && tryIt.href === stageHref(id)) expect(STAGE_WORDS[id].trial, slug).not.toBe("none");
  });

  // The rooms lead to these. An address that is gone from here has to be changed there.
  it("has a place for every stage and every metric to lead to", () => {
    const there = WITH.flatMap(({ slug, sections }) => [chapterPath(slug), ...sections.map(({ id }) => `${chapterPath(slug)}#${id}`)]);
    const places = {
      cleaning: "/learn/ingestion#cleaning", facts: "/learn/ingestion#metadata", changed_file: "/learn/ingestion#changes", cutting: "/learn/chunking#where", vectors: "/learn/embeddings#choosing", copies: "/learn/ingestion#twice",
      question: "/learn/query-rewriting", searching: "/learn/search", second_reading: "/learn/reranking#second-reader", sent: "/learn/reranking", answer: "/learn/answers#prompt", steps: "/learn/advanced-rag",
    };
    expect(Object.keys(places).sort()).toEqual(STAGES.map(({ id }) => id).sort());
    expect(Object.values(places).filter((place) => !there.includes(place))).toEqual([]);
    expect(METRICS.filter(({ id }) => !there.includes(toTheCourse(toldIn(id)!).href)).map(({ id }) => id)).toEqual([]);
  });

  it("says the same of a step, and what a pipeline of one’s own can do there", () => {
    const [before, now] = [stepsFor(false), stepsFor(true)];
    for (const id of Object.keys(before) as StepId[]) {
      const more = IN_BUILD[id];
      expect(now[id], id).toMatchObject({ ...before[id], setting: expect.any(String), ...(before[id].leftOut && { leftOut: expect.any(String) }) });
      if (!more) { expect(now[id]).toEqual(before[id]); continue; }
      expect(STAGE_WORDS, id).toHaveProperty(more.stage);
      expect(now[id].setting.endsWith(` ${more.says}`)).toBe(true);
      expect(more.says.match(/\bBuild\b/g), id).toHaveLength(1);
      expect(more.says.length, id).toBeLessThanOrEqual(STEP_LIMITS.inBuild);
      expect((more.setting ?? "").length, id).toBeLessThanOrEqual(STEP_LIMITS.setting);
      expect((now[id].leftOut ?? "").length, id).toBeLessThanOrEqual(STEP_LIMITS.leftOut);
    }
    // What would contradict the room.
    expect(now.restated.setting).not.toContain("Nothing to choose");
    expect(now.answer.setting).not.toContain("is not a setting");
  });
});

describe("what the chapters say of the rooms, by the code", () => {
  /** The names of the ways that a section tells, in their order. */
  const toldAt = (place: string) => {
    const [slug, id] = place.split("#");
    return WITH.find((one) => one.slug === slug)!.sections.find((one) => one.id === id)!.blocks.flatMap((block) => (block.type === "ways" ? block.ways.map(({ name }) => name) : []));
  };
  const named = (...ids: string[]) => ids.map((id) => OPTION_WORDS[id].name);

  it("“the first five of these ways” and the like are those that the room has", () => {
    expect(toldAt("chunking#where").slice(0, 5)).toEqual(settingOf("cutting.by").choices!.map((by) => OPTION_WORDS[`cutting.${by}`].name));
    expect(toldAt("ingestion#cleaning")).toEqual(STAGES[0].options.map(({ id }) => OPTION_WORDS[id].name));
    expect(toldAt("embeddings#choosing")).toEqual(named("vectors.minilm", "vectors.bge_small"));
    expect(toldAt("query-rewriting#wider")).toEqual(named("question.wider", "question.parts"));
    expect(toldAt("query-rewriting#routing").slice(0, 2)).toEqual(named("question.route_by_rules", "question.route_by_model"));
    expect(settingOf("sent.order").choices!.map((order) => SETTING_WORDS["sent.order"].choices![order])).toEqual(["Best first", "Both ends", "As in the file"]);
    expect(settingOf("steps.mode").choices!.filter((mode) => mode !== "straight")).toHaveLength(5);
    // And the metrics: "all seven", "all three", "all four", "all five".
    const metrics = Object.values(METRIC_WORDS).map(({ name }) => name);
    for (const [place, n] of [["retrieval-metrics#found", 7], ["retrieval-metrics#places", 3], ["rag-evaluation#passages", 3], ["rag-evaluation#correct", 4], ["rag-evaluation#citations", 5]] as const) {
      expect(toldAt(place), place).toHaveLength(n);
      expect(toldAt(place).filter((name) => !metrics.includes(name)), place).toEqual([]);
    }
    // The groups that two chapters name, since a link leads to all of the cards and the first group is open.
    const groupsOf = (slug: string) => GROUPS.filter(({ metrics: all }) => all.some((id) => toldIn(id)!.slug === slug)).map(({ title }) => title);
    expect(groupsOf("retrieval-metrics")).toEqual(["To start with", "More on the search"]);
    expect(groupsOf("rag-evaluation")).toEqual(["The answer", "The answer, judged"]);
  });

  it("has as many stages and metrics as a chapter and the README say, and ticks what a chapter says is ticked", () => {
    expect([STAGES.length, METRICS.length, METRICS.filter(({ kind }) => kind === "judged").length, WITH.length]).toEqual([12, 29, 9, 13]);
    const readme = readFileSync(path.resolve(__dirname, "../../../README.md"), "utf8");
    for (const said of ["A course of thirteen chapters", "in twelve stages", "by 29 metrics", "judges the answers for nine of them"]) expect(readme).toContain(said);
    expect(AT_FIRST).toEqual(expect.arrayContaining(["hit", "mrr"]));
    for (const id of AT_FIRST) expect(METRICS.find((one) => one.id === id)!.needs.filter((need) => ["answer", "judge"].includes(need)), id).toEqual([]);
  });

  it("an edited file stands beside the earlier one, for every pipeline", () => {
    expect(component("build/Choices.tsx")).toContain('case "changed_file.keep_both": return "This is what happens on this site today, for every pipeline."');
    expect(STAGES.find(({ id }) => id === "changed_file")!.settings).toEqual([]);
  });

  it("an answer that may go beyond the passages cannot be chosen yet", () => {
    expect(server("pipelines/answering.py")).not.toMatch(/^def helpful\(/m);
  });

  it("the model makes no test questions, and there are three other ways to some", () => {
    const offered = [...component("evaluate/Ways.tsx").matchAll(/\{ way: "(\w+)", .*\}/g)].map(([line, way]) => [way, line.includes("hidden: true")]);
    expect(offered).toEqual([["by_hand", false], ["asked_before", false], ["imported", false], ["suggested", true]]);
  });

  it("chance and length can be set where the site’s chat model takes one, and nothing says so without that", () => {
    const told = [...WITH, ...UNKNOWN].flatMap(textsOf).concat(Object.values(stepsFor(true)).map(({ setting }) => setting));
    // A text that names one of the two beside Build promises it. What each of them is, a chapter tells without the room.
    const promised = told.filter((text) => /room for chance|longest answer|how long an answer can get/i.test(text) && /\bBuild\b|can be chosen there/.test(text));
    expect(promised.length).toBeGreaterThan(2);
    expect(promised.filter((text) => !text.includes("where this site’s chat model takes one"))).toEqual([]);
    const online = ["anthropic", "gemini", "online_base", "openai_compat"].map((file) => server(`providers/${file}.py`));
    const least = online.flatMap((code) => Array.from(code.matchAll(/^ {4}MIN_OUTPUT_TOKENS(?:: int)? = ([\d_]+)/gm), ([, n]) => Number(n.replaceAll("_", ""))));
    expect(least.length).toBeGreaterThan(3);
    expect(Math.min(...least)).toBeGreaterThan(settingOf("answer.max_tokens").most!);
    // Why some take none: an online one is given more room than can be chosen in any case, and not all are sent a temperature.
    expect(["anthropic", "gemini"].filter((file) => /"temperature": /.test(server(`providers/${file}.py`)))).toEqual([]);
  });

  it("whoever runs the site chooses the chat model, and in Settings on some copies only", () => {
    const told = [...WITH, ...UNKNOWN].flatMap(textsOf).concat([stepsFor(true), stepsFor(false)].flatMap(({ answer }) => [answer.setting, answer.inShort!]), GLOSSARY["chat-model"].definition);
    expect(told.filter((text) => /\badmin (?:chooses|has chosen)\b/.test(text))).toEqual([]);
    expect(told.filter((text) => text.includes("on some copies in Settings"))).toHaveLength(6);
  });

  it("the vectors of a pipeline are kept with half as many bits", () => {
    expect(server("pipelines/sets.py")).toContain('self.vectors.astype("<f2")');
    expect(plainly("{site/bits_of_a_pipeline:count}")).toBe("16");
  });

  it("where nothing is near enough, the chat model is not asked", () => {
    expect(server("pipelines/run.py")).toContain("so the chat model was not asked.");
    expect(optionOf("sent.nothing_below").calls).toEqual([0, 0]);
  });
});

describe("which of them a site says", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it.each([
    ["built with a server that has the rooms", "/", "true", WITH],
    ["built with a server where they are turned off", "/", "false", WITHOUT],
    ["built with a server that does not speak of them", "/", undefined, WITHOUT],
    ["built by itself", "", "true", UNKNOWN],
  ] as const)("one %s", async (_, address, enabled, expected) => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", address);
    vi.stubEnv("RAG_PIPELINES__ENABLED", enabled);
    vi.resetModules();
    const { COURSE } = await import("@/content/course");
    expect(COURSE).toEqual(expected);
  });
});
