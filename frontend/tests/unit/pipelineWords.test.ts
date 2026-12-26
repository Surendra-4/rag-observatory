import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COURSE } from "@/content/course";
import { DEFAULTS, STAGES } from "@/content/pipelines";
import { GLOSSARY } from "@/lib/learn/glossary";
import { toTheCourse } from "@/lib/learn/inTheCourse";
import { optionOf, settingOf, valueAt } from "@/lib/pipelines/pipeline";
import { MODES } from "@/lib/pipelines/names";
import { PRESETS } from "@/lib/pipelines/presets";
import { ASKS, NOT_HERE, ONE_CALL, OPTION_WORDS, OTHERWISE, SETTING_WORDS, STAGE_WORDS, TURNED_ON, upTo } from "@/lib/pipelines/words";

const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src/pipelines", file), "utf8");
const settings = STAGES.flatMap((stage) => stage.settings);
const options = STAGES.flatMap((stage) => stage.options);
const ids = (all: readonly { id: string }[]) => all.map(({ id }) => id).sort();

/** The usual terms. Somebody who does not know one must be able to read a label without it. */
const TERMS = /\b(chunk\w*|embed\w*|token\w*|bm25|rrf|k1|top.?k|mmr|hyde|rerank\w*|cross-encoder|alpha|lambda|percentile|threshold|temperature|metadata|params?|hops?|retriev\w*)\b/i;

describe("the words of the Build room", () => {
  it("are there for every stage, every option and every setting, and for nothing else", () => {
    expect(Object.keys(STAGE_WORDS)).toEqual(STAGES.map(({ id }) => id));
    expect(Object.keys(OPTION_WORDS).sort()).toEqual(ids(options));
    expect(Object.keys(SETTING_WORDS).sort()).toEqual(ids(settings));
  });

  it.each(options)("say what $id does in whole sentences, few enough to be read", ({ id }) => {
    const { name, what, costs } = OPTION_WORDS[id];
    expect(name).toMatch(/^\p{L}/u);
    expect(name).not.toMatch(TERMS);
    expect(what).toMatch(/^[\p{Lu}“].*\.$/su);
    expect(what.length).toBeLessThan(270);
    if (costs) expect(costs).toMatch(/^\p{Lu}.*\.$/u);
  });

  it.each(settings)("name $id so that nobody has to know its term", ({ id, choices }) => {
    const { label, term, choices: named, what } = SETTING_WORDS[id];
    expect(label).toMatch(/^\p{Lu}/u);
    expect(label).not.toMatch(TERMS);
    if (term) expect(label.toLowerCase()).not.toContain(term.toLowerCase());
    if (what) expect(what).toMatch(/\.$|PTO = paid time off$/);
    // A choice that is an option has the option's own words.
    const chosenByOption = options.some(({ when }) => when?.setting === id);
    if (choices && (named || !chosenByOption)) expect(Object.keys(named!).sort()).toEqual([...choices].sort());
  });

  it("have a question for each group of which one is chosen, and words for choosing none of them", () => {
    for (const setting of [...Object.keys(ASKS), ...Object.keys(OTHERWISE)]) expect(() => settingOf(setting)).not.toThrow();
    for (const [setting, { value }] of Object.entries(OTHERWISE)) {
      expect(options.some(({ when }) => when?.setting === setting && when.value === value)).toBe(false);
      expect(valueAt(DEFAULTS, setting)).toBe(value);
    }
    // Every value of a choice is an option, "none of them", or a word of the setting's own.
    for (const { id, choices = [] } of settings.filter(({ kind }) => kind === "choice")) {
      for (const value of choices) {
        const known = options.some(({ when }) => when?.setting === id && when.value === value) || OTHERWISE[id]?.value === value || SETTING_WORDS[id].choices?.[value];
        expect(known, `${id}: ${value}`).toBeTruthy();
      }
    }
  });

  it("claim nothing that nobody measured", () => {
    const said = [...Object.values(STAGE_WORDS), ...Object.values(OPTION_WORDS), ...Object.values(OTHERWISE), ...Object.values(SETTING_WORDS), ...PRESETS.map((preset) => ({ what: preset.for }))];
    for (const { what } of said) expect(what ?? "").not.toMatch(/\b(better|best (?:way|choice|for)|faster|fastest|more accurate|improves?|recommended|perfect|always finds the)\b/i);
  });
});

describe("what a stage says of the course", () => {
  it.each(Object.entries(STAGE_WORDS))("leads from %s to a place that is there, by the name it has there", (_, { chapter: place }) => {
    const { href, label } = toTheCourse(place);
    expect(href).toMatch(/^\/learn\//);
    if (!place.section) return;
    const { id, title } = COURSE.find(({ slug }) => slug === place.slug)!.sections.find(({ id }) => id === place.section!.id)!;
    expect([href, label]).toEqual([`/learn/${place.slug}#${id}`, title]);
  });

  it("has the chapters explain an option by the name and the usual term that it has in the room", () => {
    const told = COURSE.flatMap(({ sections }) => sections).flatMap(({ blocks }) => blocks).flatMap((block) => (block.type === "ways" ? block.ways : []));
    const inBoth = [
      "cleaning.tidy", "cleaning.repeated_lines", "cleaning.column_names", "cleaning.hide", "facts.from_the_file", "facts.in_the_text", "copies.exact", "copies.near", "changed_file.replace",
      "cutting.length", "cutting.sentences", "cutting.breaks", "cutting.headings", "cutting.meaning", "vectors.minilm", "vectors.bge_small",
      "question.clean_up", "question.abbreviations", "question.wider", "question.parts", "question.route_by_rules", "question.route_by_model",
      "sent.neighbours", "searching.by_place", "searching.by_score", "steps.model_decides",
      "second_reading.reader", "second_reading.small_reader", "second_reading.chat_model", "answer.instructions", "answer.helpful", "answer.say_where_from",
      "steps.files_first", "steps.names", "steps.look_again", "steps.step_by_step",
    ];
    for (const id of inBoth) expect(told.find(({ name }) => name === OPTION_WORDS[id].name)?.term, id).toBe(OPTION_WORDS[id].term);
    const named = (term: string) => told.filter((way) => way.term?.includes(term)).length;
    const titles = COURSE.flatMap(({ sections }) => sections).map(({ title }) => title);
    for (const id of ["question.wordings", "question.imagined", "sent.variety"]) expect(titles, id).toContain(`${OPTION_WORDS[id].name}: ${OPTION_WORDS[id].term}`);
    for (const id of ["cutting.large", "vectors.name_in_front", "vectors.heading_in_front", "steps.straight", "sent.nothing_below"]) expect(named(OPTION_WORDS[id].term!), id).toBe(1);
    for (const id of ["answer.temperature", "answer.max_tokens"]) expect(told.find(({ name }) => name === SETTING_WORDS[id].label)?.term, id).toBe(SETTING_WORDS[id].term);
  });

  it("leads the last stages to the chapters that tell them whole", () => {
    expect(["second_reading", "sent", "answer", "steps"].map((id) => toTheCourse(STAGE_WORDS[id].chapter).href)).toEqual(["/learn/reranking#second-reader", "/learn/reranking", "/learn/answers", "/learn/advanced-rag"]);
  });

  it("has the glossary explain a way to work on a question by the name, the term and the sense that it has in the room", () => {
    const terms = Object.values(GLOSSARY).map(({ name, term }) => `${name} · ${term}`);
    for (const id of ["straight", "files_first", "names", "look_again", "step_by_step", "model_decides"]) expect(terms).toContain(`${OPTION_WORDS[`steps.${id}`].name} · ${OPTION_WORDS[`steps.${id}`].term}`);
    expect(GLOSSARY["agentic-rag"].definition).toContain(MODES.model_decides.does);
  });
});

describe("what the words take from the server", () => {
  it("is which options share one call", () => {
    const together = Array.from(server("registry.py").matchAll(/Option\("([\w.]+)", When\([^)]*\), _REPHRASE/g), ([, id]) => id);
    expect(together.length).toBeGreaterThan(3);
    expect([...ONE_CALL].sort()).toEqual(together.sort());
  });

  it("is what is said of a pipeline that looks again and hardly ever does", () => {
    // The line comes with the server's join.
    const said = existsSync(path.resolve(__dirname, "../../../src/pipelines/store.py")) && /^ANY_IS_GOOD = "(.+)"$/m.exec(server("store.py"))?.[1];
    if (said !== false) expect(SETTING_WORDS["steps.good_enough"].mind!(0)).toBe(said);
    expect(SETTING_WORDS["steps.good_enough"].mind!(0.05)).toBeNull();
  });

  it("is why something cannot be chosen", () => {
    const code = server("registry.py");
    for (const why of Object.values(NOT_HERE)) expect(code).toContain(`"${why}"`);
    expect(code).toContain(upTo("{most}"));
  });

  it("is that the text kept of a file is not cleaned, so nothing says that details are hidden before they are stored", () => {
    expect(OPTION_WORDS["cleaning.hide"].what).toMatch(/in the passages of this pipeline.*The text of your file is kept as it was read, and searches without this pipeline still find them/);
  });
});

describe("what a switch turns on", () => {
  it.each(Object.entries(TURNED_ON))("%s is within its range", (id, value) => {
    const { least = -Infinity, most = Infinity, choices, default: atFirst } = settingOf(id);
    if (typeof value === "number") {
      expect(value).toBeGreaterThanOrEqual(Math.max(least, SETTING_WORDS[id].from ?? -Infinity));
      expect(value).toBeLessThanOrEqual(most);
    } else if (Array.isArray(value)) expect(value.every((one) => choices!.includes(one))).toBe(true);
    else expect(atFirst).toBeNull();
  });

  it("is there for every number and part that can be off", () => {
    const off = options.flatMap(({ when }) => (when && ["set", "has"].includes(when.how) ? [when.setting] : []));
    const needs = off.filter((id) => ["whole", "number", "part"].includes(settingOf(id).kind) && (settingOf(id).can_be_off || settingOf(id).least === 0) && !id.startsWith("searching.only."));
    expect(needs.length).toBeGreaterThan(8);
    for (const id of needs) expect(TURNED_ON, id).toHaveProperty([id]);
  });

  it("names an option for each of them", () => {
    for (const id of ONE_CALL) expect(optionOf(id).calls).toEqual([1, 1]);
  });
});
