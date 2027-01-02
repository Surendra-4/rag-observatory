"use client";

import * as React from "react";
import { SourcePanel } from "@/components/citations/SourcePanel";
import { fileKind, fileTitle } from "@/components/files/kinds";
import { FileName } from "@/components/files/FileName";
import { IconButton } from "@/components/ui/IconButton";
import { CloseIcon } from "@/components/ui/icons";
import { Waiting } from "@/components/ui/Section";
import { Tabs } from "@/components/ui/Tabs";
import { useAsk } from "@/lib/ask/AskContext";
import { SeeAll, type Showing } from "./Conversation";
import { citedIn, evidenceOf, filesOf, type Exchange } from "./exchange";
import { HowItWasMade, NotKept } from "./HowItWasMade";
import { TITLE } from "./steps/StepsThread";
import { notMadeOf } from "./steps/throughAPipeline";

/** The second is short for the heading under it: "How this answer was made", or, where only passages were asked for, "How these passages were found". */
const tabs = (searchOnly: boolean): Array<{ id: Showing["tab"]; label: string }> => [{ id: "sources", label: "Sources" }, { id: "steps", label: searchOnly ? "How they were found" : "How it was made" }];

/**
 * The right column: where the answer on screen says so, and how it was made. It is about the last answer, or about an
 * earlier one whose number or line was pressed. `onClose`: where it lies over the conversation.
 */
export function Evidence({ exchanges, showing, at, onTab, onPassage, onOpened, onClose }: {
  exchanges: Exchange[];
  showing: Showing;
  /** When a passage was last asked for, so that the same one can be shown twice. */
  at: number;
  onTab: (tab: Showing["tab"]) => void;
  onPassage: (turn: number, passage: number) => void;
  /** Called when someone opens or closes a step. */
  onOpened: (open: boolean) => void;
  onClose?: () => void;
}) {
  const { conversation } = useAsk();
  const { turn, tab, passage } = showing;
  const last = exchanges.length - 1;
  return (
    <>
      <div className="relative shrink-0">
        <Tabs label="About the answer" tabs={tabs(exchanges[turn]?.mode === "passages")} active={tab} onChange={(id) => onTab(id as Showing["tab"])} className="px-6" />
        {onClose && <IconButton label="Close" onClick={onClose} className="absolute end-3 top-0 text-fg-muted"><CloseIcon /></IconButton>}
      </div>
      {/* Made anew for each conversation and each answer, so that it starts at its top. */}
      <div key={`${conversation?.id} ${turn} ${tab}`} role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="ask-scroll px-6 pb-8 pt-5">
        {tab === "steps"
          ? turn === last || last < 0 ? <HowItWasMade cited={last >= 0 ? citedIn(exchanges[last]) : []} onShow={(n) => onPassage(last, n)} onOpened={onOpened} onAsked={() => onClose?.()} /> : <EarlierSteps turn={turn} letGo={!!exchanges[turn].written && !exchanges[turn].sources.length} onAsked={() => onClose?.()} />
          : last < 0 ? <p className="text-balance text-[0.9375rem] text-fg-muted">Ask a question, and the passages behind its answer appear here.</p>
          : <Passages key={turn} exchange={exchanges[turn]} latest={turn === last} focus={passage === null ? null : { passage, at }} />}
      </div>
    </>
  );
}

const EarlierSteps = (props: React.ComponentProps<typeof NotKept>) => <><h2 className={TITLE}>How this answer was made</h2><NotKept {...props} /></>;

/** Where an answer says so: its passages, and under them the files it looked in. */
function Passages({ exchange, latest, focus }: { exchange: Exchange; latest: boolean; focus: React.ComponentProps<typeof SourcePanel>["focus"] }) {
  const { sources, mode, busy } = exchange;
  const { cited, reference, about } = evidenceOf(exchange);
  return (
    <>
      {(sources.length > 0 || busy) && (
        <section aria-labelledby="sources">
          <h2 id="sources" className={TITLE}>{about.title}</h2>
          {busy ? <div className="mt-4 border-t border-border pt-5"><Waiting patient unsaid label={sources.length ? "Found. They’ll show when the answer’s done" : "Looking for the passages"} /></div> : (
            <>
              <p className="mb-4 mt-1 text-sm leading-5 text-fg-muted">{about.about}</p>
              <SourcePanel sources={sources} showAll={mode === "passages"} reference={reference} focus={focus} cited={cited} />
            </>
          )}
        </section>
      )}
      {!busy && !sources.length && <p className="text-[0.9375rem] text-fg-muted">{latest ? "There are no passages to show for this question." : "The passages for this answer are gone."}</p>}
      {latest && <LookedIn exchange={exchange} />}
    </>
  );
}

/** The files the last question looked in, those with a part in the answer first. */
function LookedIn({ exchange }: { exchange: Exchange }) {
  const { asked, library, libraryError, fileGone, conversation, answer, passages } = useAsk();
  const { written, busy } = exchange;
  const used = filesOf(exchange);
  // A pipeline can keep to some files, and which those are the server does not say: only where it left none out are they all of them.
  const steps = exchange.mode === "passages" ? passages.steps : answer.steps;
  const all = !conversation?.turns.at(-1)?.pipeline || (!!steps?.narrowed && !notMadeOf(steps) && !steps.narrowed.by.some(({ setting, count }) => count > 0 && !setting.startsWith("copies.")));
  if (!library) return libraryError ? null : <div className="mt-8"><Waiting label="Loading your files" /></div>;
  if (!library.length && !fileGone) return null;
  const files = asked?.lookIn ? library.filter((d) => d.doc_id === asked.lookIn)
    : [...library].filter((d) => all || used.has(d.doc_id)).sort((a, b) => Number(used.has(b.doc_id)) - Number(used.has(a.doc_id))).slice(0, 6);
  if (!files.length && !fileGone) return null;
  return (
    <section aria-labelledby="looked" className="mt-8">
      <div className="flex items-baseline justify-between gap-4 border-b border-border pb-2">
        <h2 id="looked" className="font-display text-lg">{all || asked?.lookIn ? "Files searched" : "Files with matches"}</h2>
        {library.length > 0 && <SeeAll n={library.length} />}
      </div>
      <ul className="divide-y divide-border text-sm text-fg-muted">
        {fileGone && <FileLine name={conversation?.lookIn?.name} note="No longer in your files" />}
        {files.map((d) => <FileLine key={d.doc_id} name={d.document_name} note={used.has(d.doc_id) ? <span className="font-semibold text-fg">{written && !busy ? "Used" : "Found"}</span> : fileKind(d.document_name)} />)}
      </ul>
    </section>
  );
}

const FileLine = ({ name, note }: { name: string | null | undefined; note: React.ReactNode }) => (
  <li className="flex items-baseline justify-between gap-4 py-2">
    <span className="min-w-0 truncate font-display text-base italic text-fg" title={fileTitle(name)}><FileName name={name} oneLine /></span>
    <span className="shrink-0">{note}</span>
  </li>
);
