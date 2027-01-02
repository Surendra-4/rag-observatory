"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";
import { useInAddress } from "@/components/files/useInAddress";
import { explanationFor } from "@/components/learn/words";
import { moveTo } from "@/components/ui/keys";
import { Held } from "@/components/ui/Arrow";
import { ChevronIcon } from "@/components/ui/icons";
import { Numeral } from "@/components/ui/Numeral";
import { TermPill } from "@/components/ui/Term";
import { Thread, ThreadStep } from "@/components/ui/Thread";
import { useMedia } from "@/components/ui/useMedia";
import { STAGES } from "@/content/pipelines";
import { room } from "@/lib/pipelines/room";
import { atStage } from "@/lib/pipelines/say";
import { STAGE_WORDS } from "@/lib/pipelines/words";
import { cn } from "@/lib/utils/cn";
import { StagePanel } from "./StagePanel";
import { useRoom, useWork } from "./useRoom";
import "./build.css";

/** The two sides of the work, with a line between them: it decides how long a change takes. */
const SIDES = [
  { side: "files", name: "Works on your files", what: "A change here has their passages made anew." },
  { side: "question", name: "Works on the question", what: "A change here works at once." },
] as const;

/** The stage that is open is in the address, so that a reload and the way back find it. Nothing is kept in the browser. */
const AT_FIRST = { stage: "" };
/** What stands open beside the list while nobody has chosen. */
const FIRST = "cutting";

const anchorOf = (id: string) => `stage-${id}`;
const known = (id: string) => STAGES.some((stage) => stage.id === id);

/** The twelve stages of a pipeline: beside the open one where there is room, else a list in which each opens in place. */
export function Stages() {
  const wide = useMedia("(min-width: 64rem)");
  const [address, inAddress] = useInAddress(AT_FIRST);
  /** Where the focus goes once a stage that was asked for from elsewhere is open. */
  const [going, setGoing] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!going) return;
    const place = document.getElementById(anchorOf(going));
    // In the list it is the button that closes the stage again, which shows the ring of the keyboard. Beside it, the title.
    (wide ? place : place?.querySelector<HTMLElement>(".thread-toggle"))?.focus({ preventScroll: true });
    intoView(place, "start");
    setGoing(null);
  }, [going, wide]);
  // A link can name a stage, as the chapters of How it works do. It stands far down the page, so whoever arrives is brought to it:
  // once, and not somebody who has scrolled or begun to type while the room was loading.
  const arrived = React.useRef(false);
  React.useEffect(() => {
    if (!address || arrived.current) return;
    arrived.current = true;
    if (known(address.stage) && window.scrollY === 0 && !document.activeElement?.matches("input, textarea, select")) setGoing(address.stage);
  }, [address]);
  if (!address) return null; // before the first paint
  const chosen = known(address.stage) ? address.stage : null;
  const open = (id: string) => inAddress({ stage: id });
  const go = (id: string) => { open(id); setGoing(id); };
  return wide ? <Beside open={chosen ?? FIRST} onOpen={open} onGo={go} /> : <InPlace chosen={chosen} going={going} onOpen={open} onGo={go} />;
}

/** Said of a stage that was changed and not saved. */
const Changed = () => <span className="font-semibold text-accent-text">changed</span>;

const useChanged = (): ReadonlySet<string> => {
  useRoom();
  return new Set(room.changed());
};

// ---- Beside each other --------------------------------------------------- //

function Beside({ open, onOpen, onGo }: { open: string; onOpen: (id: string) => void; onGo: (id: string) => void }) {
  const { draft } = useWork();
  const changed = useChanged();
  const own = React.useId();
  const words = STAGE_WORDS[open];
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const to = moveTo(e, STAGES.findIndex(({ id }) => id === open), STAGES.length);
    if (to === null) return;
    e.preventDefault();
    onOpen(STAGES[to].id);
    document.getElementById(`tab-${STAGES[to].id}`)?.focus();
  };
  return (
    <div className="grid grid-cols-[15.5rem_minmax(0,1fr)] gap-x-10 xl:gap-x-12">
      <div
        role="tablist" aria-label="Stages" aria-orientation="vertical" onKeyDown={onKeyDown}
        className="sticky top-28 -mx-1 max-h-[calc(100dvh-13rem)] self-start overflow-y-auto overscroll-contain px-1 pb-1"
      >
        {SIDES.map(({ side, name, what }, i) => (
          // The names of the two sides are read out with each stage, since a list of tabs may hold nothing but tabs.
          <div key={side} role="presentation" className={cn(i > 0 && "mt-3 border-t border-accent pt-3")}>
            <p id={own + side} aria-hidden="true" className="px-3 pb-1 text-sm text-fg-muted"><span className="font-semibold text-fg">{name}.</span> {what}</p>
            {STAGES.map((stage, n) => stage.side === side && (
              <button
                key={stage.id} type="button" role="tab" id={`tab-${stage.id}`} aria-selected={stage.id === open} aria-controls={`panel-${stage.id}`} aria-describedby={own + side}
                tabIndex={stage.id === open ? 0 : -1} onClick={() => onOpen(stage.id)}
                className="grid w-full grid-cols-[2.375rem_minmax(0,1fr)] items-baseline rounded px-3 py-1 text-start transition-colors hover:bg-surface-raised aria-selected:bg-accent-soft"
              >
                <Numeral n={n + 1} className="!text-base" />
                <span className="min-w-0">
                  <span className={cn("block text-[0.9375rem] font-semibold leading-5", stage.id === open && "text-accent-text")}>
                    {STAGE_WORDS[stage.id].name}
                    {/* It points to what the press shows, beside the list. */}
                    <Held><ChevronIcon className="ms-1 inline-block -rotate-90 align-[-0.2em] text-accent-text rtl:rotate-90" /></Held>
                  </span>
                  <span className="block break-words text-[0.8125rem] leading-[1.125rem] text-fg-muted">{changed.has(STAGE_WORDS[stage.id].name) && <><Changed />, </>}{atStage(draft, stage.id)}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${open}`} aria-labelledby={`tab-${open}`} className="min-w-0">
        {/* The keyboard is brought here by "Next": it is then told the name of the stage, not all that stands in it. */}
        <div id={anchorOf(open)} tabIndex={-1} role="group" aria-labelledby={`${anchorOf(open)}-name`} className="mb-7 rounded">
          <h3 className="flex flex-wrap items-baseline gap-x-3 gap-y-1 font-display text-[1.75rem] font-normal leading-tight tracking-[-0.012em]"><span id={`${anchorOf(open)}-name`}>{words.name}</span><TermPill term={words.term} explanation={explanationFor(words.term)} name={words.name} className="font-sans" /></h3>
          <p className="mt-1.5 max-w-[58ch] text-fg-muted">{words.what}</p>
        </div>
        <StagePanel key={open} id={open} level={4} onGo={onGo} />
      </div>
    </div>
  );
}

// ---- In one list ------------------------------------------------------------- //

/** Several can be open at a time: one that closed by itself would move the page from under a thumb. */
function InPlace({ chosen, going, onOpen, onGo }: { chosen: string | null; going: string | null; onOpen: (id: string) => void; onGo: (id: string) => void }) {
  const { draft } = useWork();
  const changed = useChanged();
  const [open, setOpen] = React.useState<readonly string[]>(chosen ? [chosen] : []);
  if (going && !open.includes(going)) setOpen([...open, going]);
  return (
    <div className="build-stages space-y-9">
      {SIDES.map(({ side, name, what }) => (
        <Thread key={side} level={3} title={name} description={what} each="stage">
          {STAGES.map((stage, n) => stage.side === side && (
            <ThreadStep
              key={stage.id} id={stage.id} anchor={anchorOf(stage.id)} n={n + 1} name={STAGE_WORDS[stage.id].name} term={STAGE_WORDS[stage.id].term} explanation={explanationFor(STAGE_WORDS[stage.id].term)}
              result={<>{changed.has(STAGE_WORDS[stage.id].name) && <><Changed />, </>}{atStage(draft, stage.id)}</>} about={STAGE_WORDS[stage.id].what} open={open.includes(stage.id)}
              onOpenChange={(on) => { setOpen((all) => (on ? [...all, stage.id] : all.filter((one) => one !== stage.id))); if (on) onOpen(stage.id); }}
            >
              <StagePanel id={stage.id} level={5} onGo={onGo} />
            </ThreadStep>
          ))}
        </Thread>
      ))}
    </div>
  );
}
