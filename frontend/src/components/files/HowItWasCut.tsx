"use client";

import * as React from "react";
import { Figure } from "@/components/ui/Figure";
import { IconButton } from "@/components/ui/IconButton";
import { ChevronIcon } from "@/components/ui/icons";
import { Section } from "@/components/ui/Section";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { DocumentInNumbers } from "@/lib/api/study";
import type { DocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { formatNumber, plural } from "@/lib/utils/format";
import { between, lengthOf } from "./cuts";
import { forReading } from "./lineBreaks";
import { OnTheMap } from "./OnTheMap";
import { readingOf } from "./origin";
import { Passages } from "./Passages";
import { Strip } from "./Strip";
import { usePassagesToDraw } from "./usePassagesToDraw";

const BREAKS = [{ value: "reading", label: "For reading" }, { value: "stored", label: "As stored" }] as const;

/** The file as one strip with a line at every cut, and under it the passages to read, from the one that is chosen on. */
export function HowItWasCut({ doc, read, actions }: { doc: DocumentInNumbers; read: DocumentPassages; /** Beside its title. */ actions?: React.ReactNode }) {
  const part = React.useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = React.useState(0);
  const [pointed, setPointed] = React.useState<number | null>(null);
  const [all, setAll] = React.useState(false);
  const [breaks, setBreaks] = React.useState<(typeof BREAKS)[number]["value"]>("reading");
  const { passages, over, error } = usePassagesToDraw(doc, read);
  const folds = React.useMemo(() => passages.some(({ text }) => forReading(text, doc.format, 0)[1] !== text), [passages, doc.format]);
  const pageName = readingOf(doc.format).page?.name ?? "Page";
  const count = doc.passages;

  // However many of them are listed, the list goes on from the one that was chosen.
  const choose = (passage: number) => {
    setChosen(passage);
    setAll(false);
  };
  const describe = (i: number) => {
    const { page_number: page } = passages[i] ?? {};
    return `Passage ${formatNumber(i + 1)} of ${formatNumber(count)}${page ? `, ${pageName.toLowerCase()} ${formatNumber(page)}` : ""}${passages[i] ? `, ${lengthOf(passages[i])}` : ""}`;
  };
  const missing = over && passages.length < count
    ? `Passages ${formatNumber(passages.length + 1)} to ${formatNumber(count)} are drawn in one piece${error ? `, because their lengths did not come. ${error.message}` : ". “Show all” has them too."}`
    : null;

  return (
    <Section title="How it was cut" actions={actions} className="!mt-0"><div ref={part}>
      <Figure caption={`${plural(count, "passage")} of ${between(doc.shortest_passage, doc.longest_passage)}, drawn to scale.${count > 1 ? " Press one to read it." : ""}`}>
        <Strip passages={passages} count={count} characters={doc.characters} paged={(doc.pages ?? 0) > 1} chosen={chosen} onChoose={choose} onPoint={setPointed} pageName={pageName} describe={describe} />
      </Figure>
      {missing && <p className="mt-2 text-sm text-fg-muted">{missing}</p>}
      <div className="mt-8 grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,42rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-6 gap-y-2 pb-3">
            {count > 1 && (
              <div className="flex items-center gap-1">
                <p className="me-1 tabular-nums" style={{ minWidth: `${2 * formatNumber(count).length + 12}ch` }}><span className="font-semibold">Passage {formatNumber((pointed ?? chosen) + 1)}</span> <span className="text-fg-muted">of {formatNumber(count)}</span></p>
                <IconButton label="Previous passage" disabled={chosen === 0} onClick={() => choose(chosen - 1)}><ChevronIcon className="rotate-90 rtl:-rotate-90" /></IconButton>
                <IconButton label="Next passage" disabled={chosen >= passages.length - 1} onClick={() => choose(chosen + 1)}><ChevronIcon className="-rotate-90 rtl:rotate-90" /></IconButton>
              </div>
            )}
            {folds && <SegmentedControl label="Line breaks" options={BREAKS} value={breaks} onChange={setBreaks} className="sm:ms-auto" />}
          </div>
          <Passages doc={doc} read={read} drawn={passages} chosen={chosen} all={all} onAll={setAll} folds={folds} asStored={!folds || breaks === "stored"} part={part} />
        </div>
        {!doc.words_only && <OnTheMap doc={doc} chosen={chosen} onChoose={(passage) => { if (passage < passages.length) choose(passage); }} />}
      </div>
    </div></Section>
  );
}
