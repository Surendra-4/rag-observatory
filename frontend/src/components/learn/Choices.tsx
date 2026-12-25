import { TermPill } from "@/components/ui/Term";
import { STATIONS, type Station } from "@/lib/lab/compose";
import { composedFor, suggestedParams } from "@/lib/lab/recipes";
import { DEFAULTS } from "@/lib/learn/defaults";
import type { GlossaryId } from "@/lib/learn/glossary";
import { CHECK_WORDS, FAISS_WORDS, OWN_WORDS, STATION_WORDS, whatPartDoes } from "@/lib/learn/parts";
import { termOf } from "@/lib/learn/terms";
import { Part } from "./Part";

const own = composedFor("custom")!;

/** How FAISS writes the index that "Your own" starts with, for 1,000 passages. */
const START = own.inFaiss(suggestedParams(own, 1000, DEFAULTS.embedding.dimension), DEFAULTS.embedding.dimension).factory;

/** What can be chosen at a station: its name, the words for what it does, and the entry of the glossary for its usual term. */
function choicesAt(station: Station) {
  const { choices = [] } = own.params.find(({ key }) => key === station)!;
  return choices.map(({ value, label, term }) => {
    const part = own.planOf({ [station]: value })[station];
    const entry: GlossaryId = part === "graph" ? "hnsw" : part === null || part === "scan" ? "flat" : part;
    return { label, does: whatPartDoes(station, part), entry: term && entry };
  });
}

/** Every part "Your own" can be put together from, station by station. */
export function Choices() {
  return (
    <>
      <Part title="What there is to choose"><p>{OWN_WORDS.stations}</p></Part>
      {STATIONS.map((station) => (
        <Part key={station} title={STATION_WORDS[station].ask}>
          <p>{STATION_WORDS[station].what}</p>
          <dl className="mt-2 divide-y divide-border border-y border-border">
            {choicesAt(station).map(({ label, does, entry }) => (
              <div key={label} className="py-2">
                <dt className="flex flex-wrap items-center gap-x-2 font-semibold">{label}{entry && <TermPill {...termOf(entry)} />}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </Part>
      ))}
      <Part title={CHECK_WORDS.name}><p>{CHECK_WORDS.what}</p></Part>
      <Part title={FAISS_WORDS.name}><p>For the index this begins with, the line is <code className="text-[0.9em]">{START}</code>. {FAISS_WORDS.what}</p></Part>
    </>
  );
}
