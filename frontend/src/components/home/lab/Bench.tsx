"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";
import { PassageMap } from "@/components/lab/PassageMap";
import { ChevronIcon } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { placeOnMap } from "@/lib/lab/pca";
import { GLOSSARY } from "@/lib/learn/glossary";
import { mapShows } from "@/lib/learn/indexes";
import { cn } from "@/lib/utils/cn";
import { OPENS } from "../look";
import { QuestionLinks } from "../QuestionLinks";
import { K, PASSAGES, QUESTIONS, type Example, type Question } from "./example";
import { timeExact, type ExactTime } from "./measure";
import { ExactRow, RecipeRow } from "./RecipeRow";
import { BOARD, BUILD_SIDE, MAP_ID, MAP_SIDE, SMALL_LINK } from "./shape";
import { useRecipe, type Kind, type Picture } from "./useRecipe";

export { openExample } from "./example";

/** The lab once everything is here: the map that shows a search for a question, and an index to build that then does the search. */
export function Bench({ example }: { example: Example }) {
  const [question, setQuestion] = React.useState(QUESTIONS[0]);
  const [open, setOpen] = React.useState<Kind>("ivf");
  const recipes = { ivf: useRecipe(example, "ivf", question), hnsw: useRecipe(example, "hnsw", question) };
  const exact = useExactTime(example, recipes.ivf.progress !== null || recipes.hnsw.progress !== null);
  return (
    <>
      <div id={MAP_ID} className={MAP_SIDE}>
        <p><span className="text-fg-muted">Example question:</span> <span className="font-display text-lg italic">{question.question}</span></p>
        <div className="mb-3 mt-1 flex flex-wrap items-center justify-between gap-x-8">
          <QuestionLinks label="Example questions" questions={QUESTIONS} chosen={question.id} onChoose={setQuestion} className="max-sm:[&>span]:hidden" />
          <MapReading explained={example.projection.explained} />
        </div>
        <ExampleMap example={example} question={question} picture={recipes[open].picture} />
      </div>
      <ul className={cn(BUILD_SIDE, BOARD)}>
        {(["ivf", "hnsw"] as const).map((kind) => (
          <RecipeRow key={kind} recipe={recipes[kind]} open={open === kind} onOpen={() => setOpen(kind)} exact={exact} />
        ))}
        {/* It is there to be measured against, so it waits for something that is. */}
        {(recipes.ivf.index || recipes.hnsw.index) && <ExactRow time={exact} />}
      </ul>
    </>
  );
}

/** How long the exact scan takes for a question, once that is known. A build does not wait for it: it is timed afterwards. */
function useExactTime(example: Example, building: boolean): ExactTime {
  const [ms, setMs] = React.useState<number | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const wanted = ms === null && !error && !building;
  React.useEffect(() => {
    if (!wanted) return;
    const stop = new AbortController();
    timeExact(example, stop.signal).then((timed) => setMs(timed.ms), (error: Error) => { if (!stop.signal.aborted) setError(error); });
    return () => stop.abort();
  }, [example, wanted]);
  return { ms, error, again: () => setError(null) };
}

/** What the map leaves out, for anyone who wonders why a dot nearby was not found. */
function MapReading({ explained }: { explained: [number, number] }) {
  const { name, term, definition } = GLOSSARY.map;
  return (
    <Popover title="How to read this map" align="end" trigger={<button type="button" className={SMALL_LINK}>How to read this map</button>}>
      <p className="font-semibold">{name} <span className="font-normal text-fg-muted">{term}</span></p>
      <p>{definition}</p>
      <p className="mt-3">{mapShows(explained)}</p>
    </Popover>
  );
}

/** Without an index it shows what the exact scan finds. The numbers on it are the passages of a list that opens under it. */
function ExampleMap({ example: { projection, truth }, question, picture }: { example: Example; question: Question; picture: Picture | null }) {
  const [listed, setListed] = React.useState(false);
  const line = React.useRef<HTMLButtonElement>(null);
  const mapped = React.useId();
  const asked = picture?.question ?? question;
  const exact = truth[QUESTIONS.indexOf(asked)];
  const nearest = React.useMemo(() => exact.slice(0, K), [exact]);
  const found = picture?.found ?? nearest;
  const missed = nearest.some(({ id }) => !found.some((hit) => hit.id === id));
  const press = () => {
    setListed(!listed);
    // The list stands before this line and is longer than a phone is high: without it the line would be above the screen.
    if (listed) window.requestAnimationFrame(() => intoView(line.current, "nearest"));
  };
  return (
    <>
      <div id={mapped}>
        <PassageMap
          label="Map of the example passages" points={projection.points} passages={PASSAGES} list={listed}
          question={{ ...placeOnMap(projection, asked.vector), text: asked.question }} questionName="the example question"
          found={found} exact={picture && exact} index={picture?.index}
        />
      </div>
      <button ref={line} type="button" aria-expanded={listed} aria-controls={mapped} onClick={press} className={cn(OPENS, "mt-2")}>
        {listed ? "Hide the passages" : missed ? "Show what was found and missed" : `Show the ${K} passages found`}
        <ChevronIcon className={cn("shrink-0 transition-transform duration-200", listed && "rotate-180")} />
      </button>
    </>
  );
}
