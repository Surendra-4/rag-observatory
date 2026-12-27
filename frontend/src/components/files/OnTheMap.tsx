"use client";

import * as React from "react";
import { useDrawnMap } from "@/components/ask/steps/useDrawnMap";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { TAKES_LONG, useLong } from "@/components/ui/useLong";
import type { DocumentInNumbers } from "@/lib/api/study";
import { useLabVectors } from "@/lib/hooks/useLabVectors";
import { formatNumber } from "@/lib/utils/format";

interface Chosen {
  doc: DocumentInNumbers;
  /** The passage chosen on the strip, from 0. */
  chosen: number;
  onChoose: (passage: number) => void;
}

/** Where the passages of this file lie among all the others. Every vector is needed for that, so it comes only when it is asked for. */
export function OnTheMap(props: Chosen) {
  const titleId = React.useId();
  const [wanted, setWanted] = React.useState(false);
  return (
    <section aria-labelledby={titleId} className="min-w-0 lg:pt-1">
      <h3 id={titleId} className="font-display text-[1.375rem] leading-tight">On the map</h3>
      <p className="mb-4 mt-1.5 max-w-[24rem] text-fg-muted">Each passage is a dot. Those that say similar things are often near each other.</p>
      {wanted ? <FileMap {...props} /> : <Button variant="secondary" onClick={() => setWanted(true)}>Show the map</Button>}
    </section>
  );
}

function FileMap({ doc, chosen, onChoose }: Chosen) {
  const { data, status, progress: { done, total }, error, reload } = useLabVectors();
  const { map, error: undrawn, retry } = useDrawnMap(data);
  const colours = React.useMemo(() => [doc.doc_id], [doc.doc_id]);
  /** The dot that was pressed here, or none, for as long as the strip says what it said then. After that it is the one chosen there. */
  const [pressed, setPressed] = React.useState<{ dot: number | null; at: number }>({ dot: null, at: chosen });

  if (error && !data) return <ErrorBox title="Your passages could not be loaded" error={error} onRetry={reload} />;
  if (undrawn) return <ErrorBox title="The map could not be drawn" error={undrawn} onRetry={retry} />;
  if (!data || !map) {
    const reading = status === "loading" && total;
    return <OnItsWay value={reading ? (done / total) * 100 : null} label={reading ? `Reading your passages: ${formatNumber(done)} of ${formatNumber(total)}` : data ? "Placing your passages on the map" : "Reading your passages"} />;
  }
  const own = data.passages.findIndex((passage) => passage.doc_id === doc.doc_id && passage.chunk_index === chosen);
  const select = (id: number | null) => {
    const passage = id === null ? null : data.passages[id];
    if (passage?.doc_id === doc.doc_id && passage.chunk_index !== chosen) onChoose(passage.chunk_index);
    else setPressed({ dot: id, at: chosen });
  };
  return <map.PassageMap points={map.projection.points} passages={data.passages} startWith={colours} list={false} selected={pressed.at === chosen ? pressed.dot : own < 0 ? null : own} onSelect={select} />;
}

function OnItsWay({ value, label }: { value: number | null; label: string }) {
  const long = useLong(label);
  return (
    <>
      <ProgressBar value={value} label={label} />
      {long && <p className="mt-2 max-w-[24rem] text-sm text-fg-muted">{TAKES_LONG}</p>}
    </>
  );
}
