"use client";

import * as React from "react";
import { Scatter } from "@/components/charts/Scatter";
import { NextRoom } from "@/components/layout/NextRoom";
import { Figure } from "@/components/ui/Figure";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { TermPill } from "@/components/ui/Term";
import { useMedia } from "@/components/ui/useMedia";
import type { PassageVectors } from "@/lib/api/lab";
import { useAsk } from "@/lib/ask/AskContext";
import { useHasPipelines } from "@/lib/serverSays";
import type { Settings } from "@/lib/lab/parts";
import { termOf } from "@/lib/learn/terms";
import { formatNumber, plural } from "@/lib/utils/format";
import { Meanings, Numbers } from "./measure/Numbers";
import { Part } from "./measure/Part";
import { askedFor, pastQuestions, sameAsked, type Asked, type Choice } from "./measure/questions";
import { costOf, FLATTERED, QuestionChoice, SeeQuestions } from "./measure/QuestionChoice";
import { measuredOf, sideBySide, verdict, whatMoved, type Run } from "./measure/results";
import { Runner } from "./measure/Runner";
import { SearchSettings } from "./measure/SearchSettings";
import { useBenchmark } from "./measure/useBenchmark";
import { searchesFor } from "./measure/vectors";
import { CHANGED, useDropped, useLabRoom, type RoomIndex } from "./room";
import { ChooseAKind, RoomSection } from "./RoomSection";

/** Measures the indexes a person built against the exact scan, with the same questions for all. */
export function Benchmark() {
  const { status, data, exact, indexes } = useLabRoom();
  // The top of the room says why there is nothing to measure.
  if (status === "empty" || status === "failed") return null;
  return (
    <RoomSection id="benchmark" title="Compare them" term={<TermPill {...termOf("benchmark")} />} description="Ask every index the same questions, and see what each finds and how long it takes.">
      {!data || !exact ? <Waiting label="Reading your passages" />
        : indexes.length ? <Measuring data={data} exact={exact} indexes={indexes} />
          : <NothingBuilt />}
    </RoomSection>
  );
}

function NothingBuilt() {
  const { dropped, changed } = useDropped();
  return (
    <p className="max-w-[60ch] text-fg-muted">
      {dropped.length
        ? <>{CHANGED[changed]}, so your indexes went, and what was measured of them. <a href="#build" className="link">Build them again</a> to measure them here.</>
        : <>There is no index to measure yet. <ChooseAKind /></>}
    </p>
  );
}

function Measuring({ data, exact, indexes }: { data: PassageVectors; exact: RoomIndex; indexes: RoomIndex[] }) {
  const { conversations } = useAsk();
  const past = React.useMemo(() => pastQuestions(conversations), [conversations]);
  const { asked: before, runs } = React.useMemo(() => sideBySide([...indexes, exact]), [indexes, exact]);
  // Back from another room, the choice is still what the results were measured with.
  const [choice, setChoice] = React.useState<Choice>(() => (before ? { source: before.source, howMany: before.list.length, k: before.k } : {}));
  const asked = askedFor(choice, past, data.vectors.count);
  const current = before !== null && sameAsked(before, asked);

  const [picked, setPicked] = React.useState<string | null>(null);
  const index = indexes.find(({ id }) => id === picked) ?? indexes[0];
  const [chosen, setChosen] = React.useState<Readonly<Record<string, Settings>>>({});
  const settingsOf = ({ id, benchmark, settings }: RoomIndex) => chosen[id] ?? benchmark?.settings ?? settings;

  const run = useBenchmark();
  /** Whether the latest run was over all of them or over the chosen one. */
  const [over, setOver] = React.useState<"all" | "one">("all");
  const measure = (which: "all" | "one") => {
    setOver(which);
    void run.start(which === "all" ? [exact, ...indexes] : [index], asked, settingsOf);
  };
  // The others keep their numbers only while the questions are the same, and with a single one there is nothing to spare.
  const one = current && indexes.length > 1;
  // With one thing above the other, what is asked is folded away: the way to start it and what comes out of it are in sight together.
  const folded = useMedia("(max-width: 63.9375rem)");
  const own = runs.flatMap(({ index: { id }, benchmark }) => (id === index.id && benchmark ? [benchmark] : []));
  return (
    // What is asked at the left, what came out of it at the right, and the numbers under both: a setting and what it moves are in sight together.
    <div className="space-y-10">
      <div className="grid gap-x-14 gap-y-10 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-7">
          {/* The way to start it comes first. */}
          <div>
            <Runner label="Benchmark" run={run} mine={over === "all"} onStart={() => measure("all")} onRetry={() => measure("all")} />
            {folded && <p className="mt-3 text-sm text-fg-muted">With {inWords(asked)}. {asked.source === "past" && searchesFor(data, asked.list) > 0 && costOf(data, asked)}</p>}
          </div>
          <div className={folded ? "divide-y divide-border border-y border-border" : "contents"}>
            <Part
              folded={folded} title="Questions"
              aside={<SeeQuestions data={data} asked={asked} measured={current && own.length ? { name: index.name, recalls: own[0].recallPerQuestion } : null} />}
            >
              <QuestionChoice data={data} past={past} asked={asked} onChoose={(next) => setChoice({ ...choice, ...next })} />
            </Part>
            <Part folded={folded} title="How an index searches" description="You can change this without building it again.">
              <SearchSettings
                indexes={indexes} index={index} onIndex={setPicked}
                settings={settingsOf(index)} onSettings={(settings) => setChosen({ ...chosen, [index.id]: settings })}
              />
              {(one || over === "one") && (
                <Runner label="Only this index" run={run} mine={over === "one"} onStart={one ? () => measure("one") : null} onRetry={() => measure(one ? "one" : "all")} className="mt-5" />
              )}
            </Part>
          </div>
        </div>
        {before ? <Results runs={runs} current={current} moved={whatMoved(index, own)} /> : <NothingMeasured />}
      </div>
      {/* Outside that grid, and not in it: the figure sticks as far as its grid goes, and would lie over the table. */}
      {before && <Table runs={runs} asked={before} />}
    </div>
  );
}

/** In the place of the figure, level with the button that draws it. */
const NothingMeasured = () => <p className="max-w-[60ch] self-start text-fg-muted lg:pt-2.5">Nothing is measured yet. “Benchmark” draws what each index finds against how long it takes.</p>;

/** Left alone while a run goes on: drawing it again and again would take time from what is being timed. */
const Results = React.memo(function Results({ runs, current, moved }: {
  runs: readonly Run[];
  /** Whether that is still what the person has chosen. */
  current: boolean;
  /** What the last change of a setting did. */
  moved: string | null;
}) {
  const outcome = verdict(runs);
  return (
    <div className="min-w-0 space-y-4 lg:sticky lg:top-40 xl:top-28 lg:self-start">
      {!current && <Note>You have changed the questions since. “Benchmark” measures all of them again with the new ones.</Note>}
      <Figure caption={<><span>{outcome?.title ?? "Nothing to compare yet"}</span>. <span>{outcome?.text ?? "Only one of them was measured with these questions."}</span></>}>
        <Scatter label="Recall against time per question" indexes={measuredOf(runs)} />
      </Figure>
      {outcome?.small && <p><a href="#stress-test" className="link">Go to the stress test</a></p>}
      {moved && <p className="max-w-[68ch] border-t border-border pt-4">{moved}</p>}
    </div>
  );
});

/** Every index in numbers, and where what comes after measuring them is said. */
const Table = React.memo(function Table({ runs, asked }: { runs: readonly Run[]; /** What these were measured with. */ asked: Asked }) {
  const pipelines = useHasPipelines();
  return (
    <div className="min-w-0 [container-type:inline-size]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <p className="text-sm text-fg-muted">{measuredWith(asked)}</p>
        <Meanings note={runs.find(({ benchmark }) => benchmark)?.benchmark?.timing.note} />
      </div>
      <Numbers runs={runs} />
      {pipelines && <NextRoom href="/evaluate" className="mt-6">measure your answers in Evaluate</NextRoom>}
    </div>
  );
});

/** "9 past questions of yours, the 3 nearest passages for each" */
function inWords({ source, list, k }: Asked): string {
  const each = `${k === 1 ? "the nearest passage" : `the ${formatNumber(k)} nearest passages`} for each`;
  return `${source === "past" ? `${plural(list.length, "past question")} of yours` : `${plural(list.length, "passage")} as questions`}, ${each}`;
}

const measuredWith = (asked: Asked): string => `Measured with ${inWords(asked)}.${asked.source === "past" ? "" : ` ${FLATTERED}`}`;
