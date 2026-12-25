"use client";

import * as React from "react";
import { nameOf as nameOnMap } from "@/components/lab/map/names";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { SearchIcon } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Waiting } from "@/components/ui/Section";
import { Thread, ThreadStep } from "@/components/ui/Thread";
import type { PassageVectors } from "@/lib/api/lab";
import { useAsk } from "@/lib/ask/AskContext";
import { roomFor } from "@/lib/ask/question";
import type { Settings } from "@/lib/lab/parts";
import { howManyOf } from "@/lib/lab/words";
import { INDEXES } from "@/lib/learn/indexes";
import { count as countUse } from "@/lib/usage";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { besides, whatItDid } from "./measure/found";
import { FoundBeside } from "./measure/FoundBeside";
import { pastQuestions } from "./measure/questions";
import { SearchSettings } from "./measure/SearchSettings";
import { ToFind } from "./measure/ToFind";
import { TriedMap } from "./measure/TriedMap";
import { useTried, type Question, type Tried } from "./measure/useTried";
import { OtherModelError, vectorOf, vectorsOf } from "./measure/vectors";
import { useLabRoom, type RoomIndex } from "./room";
import { ChooseAKind, RoomSection } from "./RoomSection";

/** One question at a time: what an index finds, beside what the exact scan finds. */
export function TryQuestion() {
  const { status, data, exact } = useLabRoom();
  // The top of the room says why there is nothing to search.
  if (status === "empty" || status === "failed") return null;
  return (
    <RoomSection id="try" title="Try a question" description="See what an index finds for a question, beside what the exact scan finds.">
      {data && exact ? <Trying data={data} exact={exact} /> : <Waiting label="Reading your passages" />}
    </RoomSection>
  );
}

/** How many passages to find to begin with: as many as a person can compare at a glance. */
const USUALLY = 5;

type Setup = { k: number; settings: Readonly<Record<string, Settings>> };
/** What was set here. It is still set after a look at another room, and goes with the passages. */
const kept = new WeakMap<PassageVectors, Setup>();

function Trying({ data, exact }: { data: PassageVectors; exact: RoomIndex }) {
  const { indexes, shown, show, retry } = useLabRoom();
  const { conversations } = useAsk();
  const past = React.useMemo(() => pastQuestions(conversations), [conversations]);
  const { count } = data.vectors;
  const [setup, setSetup] = React.useState<Setup>(() => kept.get(data) ?? { k: Math.min(USUALLY, count), settings: {} });
  const change = (next: Partial<Setup>) => {
    const all = { ...setup, ...next };
    kept.set(data, all);
    setSetup(all);
  };

  // The index on the map is the one to try. Taken off the map, it is still the one that was tried here.
  const [picked, setPicked] = React.useState(shown.indexId);
  if (shown.indexId && shown.indexId !== picked) setPicked(shown.indexId);
  const index = indexes.find(({ id }) => id === picked) ?? indexes[0] ?? null;
  const settings = index ? setup.settings[index.id] ?? index.settings : {};

  const [text, setText] = React.useState(shown.question?.text ?? "");
  const [question, setQuestion] = React.useState<Question | null>(() => withVector(data, shown.question?.text));
  const [asking, setAsking] = React.useState(false);
  const asks = React.useRef(0);
  const [blank, setBlank] = React.useState(false);
  const [refusal, setRefusal] = React.useState<Error | null>(null);
  const room = roomFor("question", text);
  const { tried, error, putOnMap } = useTried(question, index, settings, setup.k);

  const ask = async (words: string) => {
    const wanted = words.trim();
    setBlank(!wanted);
    setRefusal(null);
    if (!wanted) return;
    setAsking(true);
    // A past question can be picked while another is on its way. Only the last one counts.
    const turn = ++asks.current;
    const problem = await vectorsOf(data, [wanted]).then(() => null, (error: Error) => error);
    if (turn !== asks.current) return;
    setAsking(false);
    setRefusal(problem);
    if (problem) return;
    setQuestion(withVector(data, wanted));
    countUse("question_tried", { kind: index?.kind ?? exact.kind });
  };

  return (
    <>
      {/* What is asked and what of, on one line where there is room; the settings open under the index. */}
      <div className={cn("grid items-start gap-x-14 gap-y-6", index ? "lg:grid-cols-[22rem_minmax(0,1fr)]" : "max-w-3xl")}>
        {index && (
          <div className="min-w-0 [container-type:inline-size]">
            <SearchSettings
              folded indexes={indexes} index={index} onIndex={(id) => { setPicked(id); show({ indexId: id }); }}
              settings={settings} onSettings={(next) => change({ settings: { ...setup.settings, [index.id]: next } })}
            >
              <ToFind k={setup.k} count={count} suggested={Math.min(USUALLY, count)} onChange={(k) => change({ k })} />
            </SearchSettings>
          </div>
        )}
        <form className="min-w-0 [container-type:inline-size]" noValidate onSubmit={(event) => { event.preventDefault(); if (!room.refusal) void ask(text); else document.getElementById("try-question")?.focus(); }}>
          <Field
            label="Your question" htmlFor="try-question" error={blank ? "Type a question first." : room.refusal}
            hint={<>{room.count && <span className="block tabular-nums">{room.count}</span>}A new question counts as one search toward your limit. Trying it again, here or in another index, costs nothing.</>}
            aside={past.length > 0 && <PastQuestions past={past} onPick={(one) => { setText(one); void ask(one); }} />}
          >
            <div className="flex flex-col gap-2 [@container(min-width:34rem)]:flex-row">
              <Input id="try-question" dir="auto" autoComplete="off" value={text} onChange={(event) => { setText(event.target.value); setBlank(false); }} />
              <Button type="submit" variant="secondary" loading={asking}><SearchIcon />Search</Button>
            </div>
          </Field>
        </form>
      </div>
      <ErrorBox className="mt-4" title="Your question was not searched" error={refusal ?? error} onRetry={refusal instanceof OtherModelError ? retry : () => void ask(text)} />

      <Outcome data={data} exact={exact} tried={tried} putOnMap={putOnMap} />
      {!index && <p className="mt-6 text-fg-muted">So far only the exact scan can be asked. <ChooseAKind>Build an index</ChooseAKind> to compare the two.</p>}
    </>
  );
}

const withVector = (data: PassageVectors, text: string | undefined): Question | null => {
  const vector = text === undefined ? null : vectorOf(data, text);
  return text !== undefined && vector ? { text, vector } : null;
};

function PastQuestions({ past, onPick }: { past: readonly string[]; onPick: (question: string) => void }) {
  return (
    <Popover title="Your past questions" align="end" className="w-[27rem]" trigger={<Button variant="ghost" size="sm" className="-my-2 -me-4">Your past questions</Button>}>
      {(close) => (
        <ul className="-mx-2">
          {past.map((one) => (
            <li key={one}>
              <button type="button" onClick={() => { close(); onPick(one); }} className="w-full rounded px-2 py-2.5 text-start transition-colors duration-150 hover:bg-surface-raised">
                <span dir="auto" className="line-clamp-2 break-words">{one}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

/** What came of the question. Empty until there is one, so that the sentence is read out the first time too. */
function Outcome({ data, exact, tried, putOnMap }: { data: PassageVectors; exact: RoomIndex; tried: Tried | null; putOnMap: () => void }) {
  const own = tried?.own ?? null;
  const truth = tried?.exact ?? { hits: [], compared: 0, passages: 0 };
  const sides = besides(own, truth.hits);
  const nameOf = (id: number) => nameOnMap(data.passages, id);
  const onMap = useLabRoom().shown.question !== null;
  return (
    <>
      <div className={cn(tried && "mt-7 border-t border-border pt-6")}>
        {tried && <h3 dir="auto" className="line-clamp-3 max-w-[45ch] break-words font-display text-[1.375rem] italic leading-snug">{tried.question.text}</h3>}
        <p role="status" className={cn("max-w-[68ch]", tried && "mt-1")}>
          {own ? `${own.index.name} ${howMany(sides.right, truth.hits.length)}, and compared your question with ${howManyOf(own.result.passages, data.vectors.count)} of your passages.`
            : tried && `The exact scan compared your question with all ${formatNumber(truth.passages)} passages.`}
        </p>
        {/* Its map is beside it, or further down on a phone. The room's own map has it as well, unless it was taken off there: then this puts it back. */}
        {tried && <a href={onMap ? "#question-map" : "#vectors"} onClick={putOnMap} className={cn("link mt-1 inline-block", onMap && "xl:hidden")}>See it on the map</a>}
      </div>
      {tried && (
        // Both lists beside each other need as much as the first column has.
        <div className="mt-6 grid gap-x-10 gap-y-10 xl:grid-cols-[34rem_minmax(0,1fr)] xl:items-start">
          <div className="min-w-0 space-y-8 [container-type:inline-size]">
            <FoundBeside
              own={own && { index: own.index, compared: own.result.passages, entries: sides.own, estimated: sides.estimated }}
              exact={{ index: exact, compared: truth.passages, entries: sides.exact }} nameOf={nameOf}
            />
            {own && (
              <Thread title="What this index did" description={own.index.kind === "custom" ? undefined : INDEXES[own.index.kind].idea} level={3} remember="index-search">
                {whatItDid(own, (id) => nameOf(id).inline).map(({ name, result, about }, i) => (
                  <ThreadStep key={i} id={`${own.index.kind}-${i + 1}`} n={i + 1} name={name} result={result} about={about} />
                ))}
              </Thread>
            )}
          </div>
          <div id="question-map" className="min-w-0 xl:sticky xl:top-28"><TriedMap data={data} tried={tried} /></div>
        </div>
      )}
    </>
  );
}

function howMany(right: number, of: number): string {
  if (of === 1) return right ? "found the nearest passage" : "missed the nearest passage";
  return right === of ? `found all ${formatNumber(of)} nearest passages` : `found ${right || "none"} of the ${formatNumber(of)} nearest passages`;
}
