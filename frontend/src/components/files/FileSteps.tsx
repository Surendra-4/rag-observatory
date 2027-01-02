"use client";

import * as React from "react";
import Link from "next/link";
import { VectorStrip } from "@/components/charts/VectorStrip";
import { Button, buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { IconButton } from "@/components/ui/IconButton";
import { ChevronIcon, SearchIcon } from "@/components/ui/icons";
import { Facts, Waiting } from "@/components/ui/Section";
import { Term } from "@/components/ui/Term";
import { Notes, pillOf } from "@/components/ask/steps/words";
import { StepPart, Thread, ThreadStep } from "@/components/ui/Thread";
import { labApi } from "@/lib/api";
import type { DocumentInNumbers } from "@/lib/api/study";
import type { DocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { useLatest } from "@/lib/hooks/useLatest";
import { useSetup } from "@/lib/hooks/useSetup";
import { useStepsOpened } from "@/lib/hooks/useStepsOpened";
import { FILE_STEPS, STEPS } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber, formatWhen, plural } from "@/lib/utils/format";
import { CutStep } from "./CutStep";
import { between } from "./cuts";
import { From } from "./From";
import { readingOf } from "./origin";
import { LINE, Sides, type FileStepId } from "./Sides";

/** From the file to what a question can find: every step the server took, each open to look into. */
export function FileSteps({ doc, read, source, byWordsOnly, tryCut, onAsk }: {
  doc: DocumentInNumbers;
  /** Its passages, as far as they have been read. */
  read: DocumentPassages;
  /** The path it was added from; undefined while that is not known. */
  source: string | null | undefined;
  /** No search finds it by its meaning now. */
  byWordsOnly: boolean;
  /** How often the trial of another cut was asked for from above; 0 while it was not. */
  tryCut: number;
  onAsk: () => void;
}) {
  const { setup, error, reload } = useSetup();
  const { page } = readingOf(doc.format);
  const characters = plural(doc.characters, "character");
  const onOpen = useStepsOpened("file", doc.doc_id);
  return (
    <>
      <ErrorBox title="This server’s settings could not be loaded, so its model and its limits are missing here" error={error} onRetry={reload} className="mb-6 max-w-[44rem]" />
      <Thread title="What happened to this file" large remember="file">
        <Step onOpen={onOpen} id="read" result={doc.pages && page ? `${plural(doc.pages, page.name.toLowerCase())} gave text: ${characters}` : `${characters} of text`}>
          <ReadStep doc={doc} source={source} />
        </Step>
        <Step onOpen={onOpen} id="cut" anchor="step-cut" result={`${plural(doc.passages, "passage")} of ${between(doc.shortest_passage, doc.longest_passage)}`}>
          <CutStep doc={doc} read={read} wanted={tryCut} />
        </Step>
        <Step onOpen={onOpen} id="embed" result={`${doc.passages === 1 ? "The passage" : "Each passage"} became ${setup && !doc.words_only ? `${formatNumber(setup.embedding.dimension)} numbers` : "a list of numbers"}`}>
          <VectorStep doc={doc} />
        </Step>
        <Step onOpen={onOpen} id="store" result={`Ready: it can be found by its words${byWordsOnly ? ", but not by its meaning" : " and by its meaning"}`}>
          <StoreStep onAsk={onAsk} />
        </Step>
      </Thread>
    </>
  );
}

/** One of the four, named in the words of lib/learn. */
function Step({ id, anchor, result, onOpen, children }: { id: FileStepId; anchor?: string; result: string; onOpen: (open: boolean) => void; children: React.ReactNode }) {
  return (
    <ThreadStep id={id} anchor={anchor} n={FILE_STEPS.indexOf(id) + 1} name={STEPS[id].name} {...pillOf(id)} result={result} onOpenChange={onOpen}>
      {children}
    </ThreadStep>
  );
}

function ReadStep({ doc, source }: { doc: DocumentInNumbers; source: string | null | undefined }) {
  const { setup } = useSetup();
  const { how, page } = readingOf(doc.format);
  return (
    <Sides id="read" notes={<Notes id="read" setting={setup && <p>This server takes files up to {formatBytes(setup.limits.largest_file_bytes)}.</p>} tryThis={doc.format === null ? null : undefined} />}>
      <Facts
        className="max-w-[36rem]"
        rows={[
          ...(doc.pages && page ? [[`${page.name}s that gave text`, <Counted key="pages" n={doc.pages} note={page.notCounted} />] as [string, React.ReactNode]] : []),
          ["Characters", <Counted key="characters" n={doc.characters} note={doc.passages > 1 ? "Text that two passages share counts twice." : undefined} />],
          ["From", <From key="from" source={source} />],
          ...(doc.added_at ? [["Added", formatWhen(doc.added_at)] as [string, React.ReactNode]] : []),
          ["ID", <span key="id" className="break-all font-mono text-sm font-normal">{doc.doc_id}</span>],
        ]}
      />
      <p className={cn("text-sm text-fg-muted", LINE)}>{how}</p>
    </Sides>
  );
}

function Counted({ n, note }: { n: number; note?: string }) {
  return <>{formatNumber(n)}{note && <span className="block text-sm font-normal text-fg-muted">{note}</span>}</>;
}

/** One vector of the file at a time, as it lies in the store. */
function VectorStep({ doc }: { doc: DocumentInNumbers }) {
  const { setup } = useSetup();
  const [at, setAt] = React.useState(0);
  // The server does not send the vectors of another model: nothing here could be compared with them.
  const { last, loading, error, retry } = useLatest(doc.words_only ? null : {
    key: `${doc.doc_id} ${at}`,
    ask: async (signal) => {
      const page = await labApi.getVectors({ documentIds: [doc.doc_id], limit: 1, offset: at }, signal);
      if (!page.passages.length) throw new Error("The server has no vector for this passage. The file may have been deleted.");
      return { passage: page.passages[0], values: labApi.unpack(page, 1).data };
    },
  });
  const n = (last?.passage.chunk_index ?? at) + 1;
  return (
    <Sides
      id="embed"
      notes={
        <Notes
          id="embed"
          setting={setup && (
            <Facts
              className="mt-1"
              rows={[
                [doc.words_only ? "Model in use now" : "Model", <span key="model" className="break-words">{setup.embedding.model}</span>],
                ["Numbers per vector", formatNumber(setup.embedding.dimension)],
              ]}
            />
          )}
          // Without a vector that can be compared there are no dots to look at.
          tryThis={doc.words_only ? null : <Link href={`/indexes?file=${encodeURIComponent(doc.doc_id)}`} className={buttonClass({ variant: "secondary", size: "sm" }, "mt-3")}>See them on the map</Link>}
        />
      }
    >
      {doc.words_only ? <p className={LINE}>Another embedding model than the one in use now made the vectors of this file. Vectors of two models cannot be compared, so these are not shown here.</p> : <StepPart
        title={`The vector of passage ${formatNumber(n)}`}
        aside={doc.passages > 1 && (
          <span className="-my-2 flex items-center">
            <span className="me-1 tabular-nums">{formatNumber(at + 1)} of {formatNumber(doc.passages)}</span>
            <IconButton label="The passage before" disabled={at === 0} onClick={() => setAt(at - 1)}><ChevronIcon className="rotate-90 rtl:-rotate-90" /></IconButton>
            <IconButton label="The next passage" disabled={at === doc.passages - 1} onClick={() => setAt(at + 1)}><ChevronIcon className="-rotate-90 rtl:rotate-90" /></IconButton>
          </span>
        )}
      >
        {error ? <ErrorBox title="The vector could not be loaded" error={error} onRetry={retry} /> : !last ? <Waiting label="Loading the vector" /> : (
          <div aria-busy={loading} className={cn("space-y-4 transition-opacity", loading && "opacity-50")}>
            <p dir="auto" className={cn("line-clamp-3 break-words text-fg-muted", LINE)}>{last.passage.preview}{last.passage.chars > last.passage.preview.length && "…"}</p>
            <VectorStrip label={`The vector of passage ${formatNumber(n)}`} values={last.values} />
          </div>
        )}
      </StepPart>}
    </Sides>
  );
}

function StoreStep({ onAsk }: { onAsk: () => void }) {
  const limits = useSetup().setup?.limits;
  const most = limits && [
    limits.passages_per_account && `${plural(limits.passages_per_account, "passage")} for each person`,
    limits.passages_in_all && `${formatNumber(limits.passages_in_all)} in all`,
  ].filter(Boolean).join(" and ");
  return (
    <Sides id="store" notes={<Notes id="store" setting={most !== undefined && <p>{most ? `This one allows ${most}.` : "This one has none."}</p>} />}>
      <ul className={cn("space-y-4", LINE)}>
        <li>
          <Term {...termOf("bm25")} name="By its words" className="font-semibold" />
          <p>A question finds the passages that have its words in them. Rare words count for more.</p>
        </li>
        <li>
          <Term {...termOf("vector-search")} name="By its meaning" className="font-semibold" />
          <p>A question finds the passages whose vectors are most like its own, also when they say it in other words.</p>
        </li>
      </ul>
      <Button variant="secondary" onClick={onAsk}><SearchIcon />Ask about this file</Button>
    </Sides>
  );
}
