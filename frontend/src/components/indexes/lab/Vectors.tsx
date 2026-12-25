"use client";

import * as React from "react";
import Link from "next/link";
import { IndexMark } from "@/components/charts/IndexTag";
import { VectorStrip } from "@/components/charts/VectorStrip";
import { fileTitle } from "@/components/files/kinds";
import { PassageMap } from "@/components/lab/PassageMap";
import { buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Figure } from "@/components/ui/Figure";
import { CloseIcon } from "@/components/ui/icons";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { TermPill } from "@/components/ui/Term";
import type { PassageVectors } from "@/lib/api/lab";
import { useLabVectors } from "@/lib/hooks/useLabVectors";
import type { Projection } from "@/lib/lab/pca";
import { row } from "@/lib/lab/vectors";
import { termOf } from "@/lib/learn/terms";
import { formatNumber, formatShare, modelName, plural } from "@/lib/utils/format";
import { useLabRoom } from "./room";
import { keepPlace } from "./RoomSection";
import { useAnatomy } from "./useAnatomy";

const NO_POINTS = new Float32Array();

/** What the figure is called, also where there is no figure because the passages could not be loaded. */
const TITLE = "Your passages as vectors";

/**
 * The person's passages as vectors, as a figure: the map of them with what the room shows on it, and under it how many
 * there are and what made them. A built index draws itself here: the cells it sorted them into, or the links between them.
 */
export function Vectors() {
  const { status, error, retry, data, projection } = useLabRoom();
  // The focus lands here when a link leads here, as in any section of the room.
  const place = { id: "vectors", tabIndex: -1, className: "min-w-0 focus:outline-none xl:-scroll-mt-1" };
  if (status === "failed") return <section {...place} aria-label={TITLE}><ErrorBox title="Your passages could not be loaded" error={error} onRetry={retry} /></section>;
  const some = !!data?.vectors.count;
  return (
    <section {...place} aria-labelledby="vectors-title">
      <Figure caption={<><h3 id="vectors-title" className="inline font-display font-normal italic">{TITLE}</h3>.</>}>
        {status === "empty" ? <PassageMap points={NO_POINTS} emptyAction={<Link href="/files" className={buttonClass({ variant: "secondary" })}>Add a file</Link>} />
          : (
            <>
              <Reading />
              {data && projection ? <OnTheMap data={data} projection={projection} /> : <PassageMap points={NO_POINTS} loading />}
            </>
          )}
      </Figure>
      {(some || !!data?.leftOut || status === "loading") && (
        // The room for it is kept while they are on their way, so that nothing under it moves when they come.
        <p className="mt-1.5 min-h-[4.5rem] max-w-[74ch] text-[0.9375rem] text-fg-muted sm:min-h-12">
          {some && <>{inNumbers(data)} <TermPill {...termOf("embedding")} /></>}
          {projection && <> The map shows {formatShare(projection.explained[0] + projection.explained[1])} of their differences. <TermPill {...termOf("map")} /></>}
          {!!data?.leftOut && ` ${leftOutOf(data)}`}
        </p>
      )}
    </section>
  );
}

function inNumbers({ vectors: { count, dim }, passages, model }: PassageVectors): React.ReactNode {
  const files = new Set(passages.map((passage) => passage.doc_id)).size;
  // The name of a model has hyphens in it, and is not to be broken at one.
  return <>{plural(count, "passage")} from {plural(files, "file")}. Each is {formatNumber(dim)} numbers, made by <span className="whitespace-nowrap">{modelName(model)}.</span></>;
}

/** How many passages another model made the vectors of, and what brings them back. */
function leftOutOf({ leftOut, vectors: { count } }: PassageVectors): string {
  const [are, their, vectors] = leftOut === 1 ? ["is", "its file is", "its vector"] : ["are", "their files are", "their vectors"];
  return `${plural(leftOut, count ? "more passage" : "passage")} ${are} left out until ${their} added again, because another model made ${vectors}.`;
}

/** How far the vectors are on their way here: the first time, and again after the files or the model changed. */
function Reading() {
  const { data, status, progress: { done, total }, error, reload } = useLabVectors();
  if (status === "failed" && data) return <ErrorBox className="mb-4" title="Your passages could not be read again" error={error} onRetry={reload} />;
  if (status !== "loading") return null;
  const what = data ? "Reading your passages again" : "Reading your passages";
  // As tall as the line above the map that takes its place.
  return <ProgressBar className="mb-3 min-h-10" value={total ? (done / total) * 100 : null} label={total ? `${what}: ${formatNumber(done)} of ${formatNumber(total)}` : what} />;
}

function OnTheMap({ data, projection }: { data: PassageVectors; projection: Projection }) {
  const { lab, indexes, shown: { question, indexId }, show } = useLabRoom();
  const index = indexes.find((one) => one.id === indexId) ?? null;
  const { anatomy, error } = useAnatomy(lab, index);
  const cameFrom = useFileInAddress();
  const [chosen, setChosen] = React.useState<number | null>(null);
  const id = React.useId();

  return (
    <>
      {/* One line on a wide screen whatever is on the map, so the map does not jump when something is put there. */}
      <div className="mb-2 flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2">
        <p id={id} className="text-fg-muted">On the map{!index && !question && ": your passages"}</p>
        {(index || question) && (
          <ul aria-labelledby={id} className="flex min-w-0 flex-wrap gap-2">
            {index && <li className="min-w-0"><TakeOff name={index.name} onClick={() => show({ indexId: null })}><IndexMark kind={index.kind} /><span className="truncate">{index.name}</span></TakeOff></li>}
            {question && <li><TakeOff name="your question" onClick={() => show({ question: null })}>Your question</TakeOff></li>}
          </ul>
        )}
      </div>
      {index && <ErrorBox className="mb-4" title={`${index.name} could not be drawn`} error={error} />}
      <PassageMap
        points={projection.points} passages={data.passages} startWith={cameFrom} list={false} selected={chosen} onSelect={setChosen}
        question={question && { ...question.at, text: question.text }} found={question?.found} exact={question?.truth}
        index={index && anatomy && { kind: index.kind, name: index.kind === "custom" ? index.name : undefined, anatomy, steps: question?.steps }}
      />
      {chosen !== null && (
        <div className="mt-6">
          <h4 className="mb-1 font-semibold">The vector of <bdi dir="auto">{fileTitle(data.passages[chosen].document_name)}</bdi>, passage {formatNumber(data.passages[chosen].chunk_index + 1)}</h4>
          <VectorStrip label="Its numbers" values={row(data.vectors, chosen)} />
        </div>
      )}
    </>
  );
}

/** Something on the map, and the way to take it off. */
function TakeOff({ name, onClick, children }: { name: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button ref={keepPlace} type="button" aria-label={`Take ${name} off the map`} onClick={onClick} className="chip max-w-full">
      {children}
      <CloseIcon className="shrink-0 text-fg-muted" />
    </button>
  );
}

/** The file in "/indexes?file=…": the one a person was looking at when they pressed "See them on the map". */
function useFileInAddress(): string[] {
  const [files, setFiles] = React.useState<string[]>([]);
  React.useEffect(() => setFiles(new URLSearchParams(window.location.search).getAll("file")), []);
  return files;
}
