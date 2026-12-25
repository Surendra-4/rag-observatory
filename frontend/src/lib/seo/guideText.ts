/**
 * The guide "How it works" as a text: what `components/learn/LearnPage.tsx` shows to someone without an account, with all of
 * it open, in its order. The words are those of `lib/learn`. The small titles, which the components keep to themselves, are
 * here a second time, and `tests/unit/seo/guide.test.tsx` holds them to the page. Its drawings are left out.
 */

import { SECTIONS, recipeWith, settingsOf } from "@/components/learn/anchors";
import { STATIONS, type Station } from "@/lib/lab/compose";
import { FAMILIES, composedFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { DEFAULTS } from "@/lib/learn/defaults";
import { MEASURED_HERE } from "@/lib/learn/findings";
import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryId } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { ASPECTS, FAMILY_WORDS, INDEXES, SETTINGS, SMALL_LIBRARY_NOTE, type Aspect, type SettingKey } from "@/lib/learn/indexes";
import { CHECK_WORDS, FAISS_WORDS, OWN_WORDS, STATION_WORDS, whatPartDoes } from "@/lib/learn/parts";
import { ANSWER_STEPS, FILE_STEPS, STEPS, TWO_HALVES, type StepId } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { absolute } from "@/lib/site";
import { code, heading, link, list, p, strong, type Block, type Words } from "./document";

export const GUIDE = { title: "How it works", line: "What happens to a file you add and to a question you ask, step by step." } as const;

type SectionId = (typeof SECTIONS)[number]["id"];

const ASPECT_IDS = Object.keys(ASPECTS) as Aspect[];

/** A plain name with its usual term, unless that only says the name again. */
const withTerm = (name: string, term: string): string => (name.toLowerCase().endsWith(term.toLowerCase()) ? name : `${name} (${term})`);

/** All of the guide under its title. */
export const textOfGuide = (): Block[] => SECTIONS.flatMap(({ id, title }) => [heading(2, title), ...PARTS[id]()]);

/** What is in each part of the guide, in a line. */
export const inPart: Readonly<Record<SectionId, () => string>> = {
  file: () => `${TWO_HALVES.file} ${FILE_STEPS.map((id) => STEPS[id].name).join(", ")}.`,
  question: () => `${TWO_HALVES.question} ${ANSWER_STEPS.map((id) => STEPS[id].name).join(", ")}.`,
  indexes: () => `${FAMILIES.flatMap(({ kinds }) => kinds.map((kind) => withTerm(INDEXES[kind].name, INDEXES[kind].term))).join(", ")}.`,
  experiments: () => `${LAB_GUIDE.map(({ title }) => title).join(". ")}.`,
  glossary: () => `${Object.keys(GLOSSARY).length} terms, each by a plain name and by its usual one.`,
};

const PARTS: Readonly<Record<SectionId, () => Block[]>> = {
  file: () => [p(TWO_HALVES.file), ...FILE_STEPS.flatMap(step)],
  question: () => [p(TWO_HALVES.question), ...ANSWER_STEPS.flatMap(step)],
  indexes: () => [
    heading(3, SMALL_LIBRARY_NOTE.title),
    ...SMALL_LIBRARY_NOTE.paragraphs.map((text) => p(text)),
    ...measuredHere("indexes"),
    ...FAMILIES.flatMap(({ id, kinds }) => [heading(3, FAMILY_WORDS[id].heading), p(FAMILY_WORDS[id].line), ...kinds.flatMap(kindOfIndex)]),
  ],
  experiments: () => [
    p("To do with files of your own, once you have an account."),
    ...LAB_GUIDE.flatMap(({ title, learn, steps, notice, room }, i) => [
      heading(3, `${i + 1}. ${title}`), p(learn),
      p(strong("What to do"), ", in ", link(absolute(room.href), room.name), ":"), list(steps.map((text) => [text]), true),
      p(strong("What to notice:"), ` ${notice}`),
    ]),
  ],
  glossary: () => GLOSSARY_GROUPS.flatMap(({ id: group, title }) => [
    heading(3, title),
    list(Object.values(GLOSSARY).filter((entry) => entry.group === group).map(({ name, term, definition }) => [strong(name.toLowerCase() === term.toLowerCase() ? name : `${name} (${term})`), `: ${definition}`])),
  ]),
};

function step(id: StepId, i: number): Block[] {
  const { name, term, words, what, how, setting, look, leftOut } = STEPS[id];
  return [
    heading(3, `${i + 1}. ${withTerm(name, termOf(term).term)}`),
    p(strong(what)),
    p(how),
    p(strong("Setting:"), ` ${setting}`),
    ...(leftOut ? [p(strong("When it is left out:"), ` ${leftOut}`)] : []),
    ...measuredHere(id),
    p(strong("Try this:"), ` Look at ${look.charAt(0).toLowerCase()}${look.slice(1)}`),
    p(strong("Words to know:"), ` ${words.map((word: GlossaryId) => withTerm(termOf(word).name, termOf(word).term)).join(", ")}`),
  ];
}

function kindOfIndex(kind: IndexKind): Block[] {
  const { name, term, idea, search, trade, choose } = INDEXES[kind];
  return [
    heading(4, withTerm(name, term)),
    p(strong(idea)),
    p(strong("How a search goes:")), list(search.map((text) => [text]), true),
    p(strong("What it gives and what it costs:")), list(ASPECT_IDS.map((aspect) => [strong(`${ASPECTS[aspect]}:`), ` ${trade[aspect]}`])),
    p(strong("When to choose it:"), ` ${choose}`),
    ...(kind === "custom" ? choices() : []),
    ...settings(kind),
  ];
}

const CHANGES = { better: "Better", worse: "Worse", mixed: "Mixed", same: "Same" } as const;

/** What raising each setting does. One that several kinds have is explained at the first of them, where its address on the page leads as well. */
function settings(kind: IndexKind): Block[] {
  const explainedAt = (key: SettingKey) => recipeWith(key)!.kind;
  const here = settingsOf(kind).filter((key) => explainedAt(key) === kind);
  const elsewhere = settingsOf(kind).filter((key) => explainedAt(key) !== kind);
  const nameOf = (key: SettingKey): Words => [`${SETTINGS[key].label} (`, code(key), ")"];
  return [
    ...(here.length ? [
      p(strong("What raising each setting does:")), list(here.map((key) => [...nameOf(key), `: ${SETTINGS[key].what}`])),
      {
        type: "table", numbers: [false, ...ASPECT_IDS.map(() => false)], head: [["Setting"], ...ASPECT_IDS.map((aspect) => [ASPECTS[aspect]])],
        rows: here.map((key) => [[SETTINGS[key].label], ...ASPECT_IDS.map((aspect) => {
          const { change, text } = SETTINGS[key].raising[aspect];
          return [`${CHANGES[change]}. ${text}`];
        })]),
      } satisfies Block,
    ] : []),
    ...(elsewhere.length ? [p(strong("Settings explained with another kind:"), ` ${elsewhere.map((key) => `${SETTINGS[key].label} (${INDEXES[explainedAt(key)].name})`).join(", ")}.`)] : []),
  ];
}

const own = composedFor("custom")!;

/** Every part "Your own" can be put together from, station by station, as in `components/learn/Choices.tsx`. */
function choices(): Block[] {
  const { dimension } = DEFAULTS.embedding;
  const start = own.inFaiss(suggestedParams(own, 1000, dimension), dimension).factory;
  if (!start) throw new Error("FAISS has no line for the index that “Your own” begins with.");
  const at = (station: Station): Words[] => own.params.find(({ key }) => key === station)!.choices!.map(({ value, label, term }) => [
    strong(term ? withTerm(label, term) : label), `: ${whatPartDoes(station, own.planOf({ [station]: value })[station])}`,
  ]);
  return [
    p(strong("What there is to choose:"), ` ${OWN_WORDS.stations}`),
    ...STATIONS.flatMap((station) => [p(strong(STATION_WORDS[station].ask), ` ${STATION_WORDS[station].what}`), list(at(station))]),
    p(strong(`${CHECK_WORDS.name}:`), ` ${CHECK_WORDS.what}`),
    p(strong(`${FAISS_WORDS.name}:`), " For the index this begins with, the line is ", code(start), `. ${FAISS_WORDS.what}`),
  ];
}

/** The way from a lesson to the posts that put it to the test, as in `components/learn/MeasuredHere.tsx`. */
function measuredHere(id: keyof typeof MEASURED_HERE): Block[] {
  const links = MEASURED_HERE[id];
  return links ? [p(strong("Measured here:"), ...links.flatMap(({ href, label }) => [" ", link(absolute(href), label)]))] : [];
}
