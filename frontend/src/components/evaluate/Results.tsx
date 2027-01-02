"use client";

import * as React from "react";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { NextRoom } from "@/components/layout/NextRoom";
import { ExportRun } from "@/components/pipelines/ExportRun";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Waiting } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import type { RunEntry } from "@/lib/api/evaluate";
import { useAsk } from "@/lib/ask/AskContext";
import { room } from "@/lib/evaluate/room";
import { wordsOf } from "@/lib/evaluate/words";
import { formatWhen, plural } from "@/lib/utils/format";
import { measuredIn } from "./Averages";
import { keepFocus, RoomPart } from "./RoomPart";
import { RunView } from "./RunView";
import { useExample } from "./useExample";
import { useRoom } from "./useRoom";

export const pipelineName = (name: string | null): string => name ?? "As the site does it";

/** A run in one line, to tell it from the others: "My pipeline, today, 14:02: 24 questions of “My test questions”". A list cuts off its end first. */
export const inALine = ({ pipeline_name, test_set_name, of, made_at }: RunEntry): string =>
  `${pipelineName(pipeline_name)}, ${formatWhen(made_at)}: ${plural(of, "question")} of “${test_set_name}”`;

const listed = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "nothing");

/** The run that is chosen, or the example while there is none. */
export function Results() {
  const { runs, run, notDeleted } = useRoom();
  const list = room.newestFirst();
  const own = React.useId();
  if (!runs.answer && runs.error) return <RoomPart id="results"><ErrorBox title="Your runs did not load" error={runs.error} onRetry={() => void room.loadRuns()} className="max-w-[44rem]" /></RoomPart>;
  // One and the same part whatever it holds, or the list beside the page would go on watching one that is gone.
  if (!list.length) return runs.loading ? <RoomPart id="results"><Waiting label="Loading your runs" /></RoomPart>
    : <RoomPart id="results" description="Your results will stand here. Until then this is an example: the five questions of the home page, asked of the four texts there. The marks were set by hand."><TheExample /></RoomPart>;
  const entry = list.find(({ id }) => id === run.id) ?? list[0];
  return (
    <RoomPart
      id="results" description="What came of a run, on average and question by question."
      actions={<ConfirmButton confirm="Delete run" about={inALine(entry)} onConfirm={() => void room.deleteRun(entry.id).then(() => keepFocus("results"))}>Delete</ConfirmButton>}
    >
      <div className="mb-8 max-w-[44rem]">
        <label htmlFor={own} className="mb-1.5 block font-semibold">Run</label>
        <Select id={own} value={entry.id} onChange={(e) => void room.openRun(e.target.value)} options={list.map((one) => ({ value: one.id, label: inALine(one) }))} />
      </div>
      <ErrorBox title="The run was not deleted" error={notDeleted} className="mb-8 max-w-[44rem]" />
      {run.error && <ErrorBox title="This run did not load" error={run.error} onRetry={() => void room.openRun(entry.id)} className="mb-8 max-w-[44rem]" />}
      {run.answer ? <TheRun /> : run.loading && <Waiting label="Loading the run" />}
    </RoomPart>
  );
}

function TheRun() {
  const { run: { answer }, going } = useRoom();
  const { library } = useAsk();
  const run = answer!;
  const { entry, results, questions, texts } = run;
  // Those that the server left out for their number do not come by asking again.
  const missing = !run.texts_left_out && results.some(({ found, sent }) => [...found, ...sent].some(({ doc_id, start, end }) => !(`${doc_id}:${start}:${end}` in texts)));
  if (!results.length) return (
    <div className="max-w-[66ch] space-y-2 text-pretty text-fg-muted">
      <p>{going?.id === entry.id ? "The first results come in a moment." : `Nothing is measured yet: this run stands at 0 of ${plural(entry.of, "question")}.`}</p>
      <p>It measures {listed(measuredIn(run).map((id) => `“${wordsOf(id).name}”`))}{entry.judged > 0 && `, and has ${plural(entry.judged, "answer")} judged`}.</p>
    </div>
  );
  const passages = entry.k === 1 ? "the first passage" : `the first ${entry.k} passages`;
  return (
    <>
      <RunView
        key={entry.id} run={{ entry, questions, results, texts, texts_left_out: run.texts_left_out }}
        fileName={(docId) => library?.find(({ doc_id }) => doc_id === docId)?.document_name}
        // A slice brings places and no words. They are fetched once somebody wants to read them.
        onOpen={() => { if (missing) void room.openRun(entry.id); }}
        caption={<>{pipelineName(entry.pipeline_name)}, over {entry.done < entry.of ? `${entry.done} of ${plural(entry.of, "question")} so far` : plural(entry.done, "question")}. {passages.replace(/^t/, "T")} {entry.k === 1 ? "counts" : "count"}.</>}
      />
      {run.texts_left_out > 0 && <p className="mt-6 max-w-[66ch] text-pretty text-fg-muted">This run has more text than the server sends at once: the words of {plural(run.texts_left_out, "passage")} are not shown.</p>}
      {entry.state === "done" && <NextRoom href="/build" className="mt-8">change one stage in Build, then measure again</NextRoom>}
      {entry.state === "done" && (
        <div className="mt-10 border-t border-border pt-5">
          <h3 className="font-semibold">Take this measurement elsewhere</h3>
          <p className="mb-3 mt-0.5 max-w-[66ch] text-pretty text-fg-muted">As a file: what was asked, found and answered as the library RAGAS reads it, or a table with the score of every question.</p>
          <ExportRun id={entry.id} />
        </div>
      )}
    </>
  );
}

/** Before there is a run of one's own. */
function TheExample() {
  const { answer, error, retry } = useExample(true);
  if (error) return <ErrorBox title="The example did not load" error={error} onRetry={retry} className="max-w-[44rem]" />;
  if (!answer) return <Waiting label="Loading the example" />;
  return <RunView run={answer} caption={`An example: ${plural(answer.entry.done, "question")} about the texts on the home page. The first ${answer.entry.k} passages count.`} />;
}
