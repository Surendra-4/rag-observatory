import { recipeWith, settingsOf } from "@/components/learn/kindSettings";
import { STATIONS, type Station } from "@/lib/lab/compose";
import { FAMILIES, composedFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { DEFAULTS } from "@/lib/learn/defaults";
import { ASPECTS, FAMILY_WORDS, INDEXES, SETTINGS, SMALL_LIBRARY_NOTE, type Aspect, type SettingKey } from "@/lib/learn/indexes";
import { CHECK_WORDS, FAISS_WORDS, OWN_WORDS, STATION_WORDS, whatPartDoes } from "@/lib/learn/parts";
import { code, heading, list, p, strong, type Block, type Words } from "./document";
import { withTerm } from "./guideText";

const ASPECT_IDS = Object.keys(ASPECTS) as Aspect[];
/** As on the page (`components/learn/course/KindsHere.tsx`). */
const CHANGES = { better: "Better", worse: "Worse", mixed: "Mixed", same: "Same" } as const;

/** Every kind of index with its settings as a text: what the chapter on them shows, with all of it open. */
export const textOfKinds = (): Block[] => [
  heading(3, SMALL_LIBRARY_NOTE.title), ...SMALL_LIBRARY_NOTE.paragraphs.map((text) => p(text)),
  ...FAMILIES.flatMap(({ id, kinds }) => [heading(3, FAMILY_WORDS[id].heading), p(FAMILY_WORDS[id].line), ...kinds.flatMap(kindOfIndex)]),
];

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
