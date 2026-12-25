"use client";

import * as React from "react";
import { Notes } from "@/components/ask/steps/words";
import { intoView } from "@/components/citations/intoView";
import { Button } from "@/components/ui/Button";
import { ChevronIcon } from "@/components/ui/icons";
import { Facts } from "@/components/ui/Section";
import type { DocumentInNumbers } from "@/lib/api/study";
import type { DocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { AnotherCut } from "./AnotherCut";
import { beginningOf } from "./cuts";
import { LINE, Sides } from "./Sides";

/** What decided where the passages were cut, and a trial of other sizes. The passages themselves are at the top of the page. */
export function CutStep({ doc, read }: { doc: DocumentInNumbers; read: DocumentPassages }) {
  const { chunk_size, overlap, note } = doc.cut;
  const beginning = React.useMemo(() => beginningOf(read.passages, overlap), [read.passages, overlap]);
  const trialId = React.useId();
  // Null until it is opened for the first time. After that it stays as it was left.
  const [trial, setTrial] = React.useState<boolean | null>(null);

  // It opens under both columns, which can be below the screen.
  React.useEffect(() => {
    if (trial) intoView(document.getElementById(trialId), "nearest");
  }, [trial, trialId]);

  return (
    <>
      <Sides
        id="cut"
        notes={
          <Notes
            id="cut"
            tryThis={
              <Button variant="secondary" size="sm" aria-expanded={!!trial} aria-controls={trialId} onClick={() => setTrial(!trial)} className="mt-3">
                Try another cut<ChevronIcon className={cn("transition-transform duration-200", trial && "rotate-180")} />
              </Button>
            }
          />
        }
      >
        <Facts className="max-w-[36rem]" rows={[["Passage size", plural(chunk_size, "character")], ["Overlap", plural(overlap, "character")]]} />
        <p className={cn("text-sm text-fg-muted", LINE)}>{note}</p>
      </Sides>
      <div id={trialId} hidden={!trial} className="border-t border-border pt-6">
        {trial !== null && <AnotherCut doc={doc} beginning={beginning} loading={read.loading} problem={read.error} onRetry={read.loadMore} />}
      </div>
    </>
  );
}
