"use client";

import "./ask.css";
import * as React from "react";
import { icon } from "@/components/ui/icon";
import { useSay } from "@/components/ui/Toast";
import { useMedia } from "@/components/ui/useMedia";
import { useAsk } from "@/lib/ask/AskContext";
import { useStepsOpened } from "@/lib/hooks/useStepsOpened";
import { Composer } from "./Composer";
import { Conversation, NoFiles, Start, type Showing } from "./Conversation";
import { Drawer } from "./Drawer";
import { Evidence } from "./Evidence";
import type { Exchange } from "./exchange";
import { Heard } from "./Heard";
import { NewQuestion, Side } from "./Side";

const ListIcon = icon(<path d="M4 6h16M4 12h16M4 18h10" />);

/** Browser storage: whether the steps are "open" or "closed". */
const KEY = "rag_answer_steps";

/** The sources, until someone opens the steps, and then the steps beside every answer after that. */
function useTab(): [tab: Showing["tab"], choose: (tab: Showing["tab"], now?: boolean) => void] {
  const [tab, setTab] = React.useState<Showing["tab"]>(() => {
    try { return window.localStorage.getItem(KEY) === "open" ? "steps" : "sources"; } catch { return "sources"; }
  });
  /** `now`: only for the answer on screen. Going to one of its passages says nothing of the next. */
  const choose = (next: Showing["tab"], now = false) => {
    setTab(next);
    if (!now) try { window.localStorage.setItem(KEY, next === "steps" ? "open" : "closed"); } catch { /* It lasts as long as the page, then. */ }
  };
  return [tab, choose];
}

/** The conversation on screen, question by question. Those before the last are as they were saved. */
function useExchanges(): Exchange[] {
  const { asked, thread, conversation, answer, passages, busy } = useAsk();
  if (!asked) return [];
  const searched = asked.mode === "passages";
  return [
    ...thread.map(({ question, mode, answer: written }, i) => ({ question, mode, written, sources: conversation?.turns[i]?.sources ?? [] })),
    // An answer that failed partway is not shown, so it must not choose what gets marked either.
    { question: asked.question, mode: asked.mode, written: searched || answer.state === "error" ? "" : answer.answer, sources: searched ? passages.results ?? [] : answer.sources, busy },
  ];
}

/**
 * The room as an app that fills the window: your conversations at the left, the one on screen in the middle with the box to
 * ask in at its foot, and at the right where its answer comes from and how it was made. In a narrower window the right
 * column, and on a phone the left one too, slides in over the conversation.
 */
export function AskPage() {
  const { asked, library, libraryError, conversation, conversations, syncProblem, thread, setMode } = useAsk();
  const exchanges = useExchanges();
  // The address of the search page there once was leads here with it (next.config.ts).
  React.useEffect(() => { if (new URLSearchParams(window.location.search).get("mode") === "passages") setMode("passages"); }, [setMode]);
  // In a low window, as on a phone on its side, the room scrolls as a whole. A column as long as the list of conversations would
  // stretch it, and leave an empty page under the answer.
  const low = useMedia("(max-height: 30rem)");
  const sideAway = useMedia("(max-width: 53.6875rem)") || low;
  const panelAway = useMedia("(max-width: 73.6875rem)") || low;
  const [drawer, setDrawer] = React.useState<"side" | "panel" | null>(null);
  const close = () => setDrawer(null);
  const [tab, setTab] = useTab();
  const say = useSay();
  const opened = useStepsOpened("answer", `${thread.length} ${asked?.question}`);

  // What was pressed goes with the answer it was pressed in: the next one starts with its own.
  const turn = conversation?.turns.at(-1)?.id;
  const [pressed, setPressed] = React.useState<{ in: string | undefined; turn: number; passage: number | null; at: number } | null>(null);
  const last = exchanges.length - 1;
  const own = pressed && pressed.in === turn && pressed.turn <= last ? pressed : null;
  const showing: Showing = { turn: own?.turn ?? last, tab, passage: own?.passage ?? null };
  const show = (next: Showing["tab"], at: number, passage: number | null) => {
    setTab(next, passage !== null);
    setPressed({ in: turn, turn: at, passage, at: Date.now() });
    if (panelAway) setDrawer("panel"); // there the focus goes to the passage (SourcePanel)
    else if (passage !== null) say(`Passage ${passage} is shown under Sources.`);
  };
  const onPassage = (at: number, passage: number) => show("sources", at, passage);
  const onSteps = (at: number) => { show("steps", at, null); if (at === last) opened(true); };

  // Only the server can say that there are no files. A list that could not be read says nothing.
  const nothing = !asked && library?.length === 0 && !libraryError;
  // Without files there is a left column only for the conversations about those there were.
  const side = !nothing || conversations.length > 0 || !!syncProblem;
  const panel = !nothing;
  const evidence = <Evidence exchanges={exchanges} showing={showing} at={own?.at ?? 0} onTab={(next) => { setTab(next); if (next === "steps" && showing.turn === last && asked) opened(true); }} onPassage={onPassage} onOpened={opened} onClose={panelAway ? close : undefined} />;
  return (
    <div className="ask-room" data-side={(side && !sideAway) || undefined} data-panel={(panel && !panelAway) || undefined}>
      {side && (sideAway
        ? <Drawer open={drawer === "side"} onClose={close} from="start" label="Your conversations" className="max-w-[min(19rem,86vw)] !bg-surface-raised"><Side onDone={close} /></Drawer>
        : <aside aria-label="Your questions" className="flex min-h-0 flex-col border-e border-border bg-surface-raised"><Side /></aside>)}
      <div className="flex min-h-0 min-w-0 flex-col">
        <Heard exchange={exchanges[last]} />
        {side && sideAway && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 border-b border-border px-3 py-1.5 max-[21.8125rem]:gap-x-2">
            {/* Beside the button for as long as there is room for both, in two lines if need be. Larger letters put the button under it. */}
            <div className="min-w-0 flex-1 basis-32"><button type="button" aria-haspopup="dialog" onClick={() => setDrawer("side")} className="flex min-h-11 items-center gap-2 rounded px-2 text-start text-[0.96875rem] font-semibold hover:bg-surface-raised"><ListIcon className="text-lg" />Your conversations</button></div>
            {asked && <NewQuestion className="max-[21.8125rem]:px-2" />}
          </div>
        )}
        {asked ? <Conversation exchanges={exchanges} showing={panelAway && drawer !== "panel" ? null : showing} onPassage={onPassage} onSteps={onSteps} /> : nothing ? <NoFiles /> : <Start />}
        {!nothing && <Composer lookIn={sideAway} />}
      </div>
      {panel && (panelAway
        ? <Drawer open={drawer === "panel"} onClose={close} from="end" label="Sources and steps of the answer" className="max-w-[26.5rem]">{evidence}</Drawer>
        : <aside aria-label="Sources and steps of the answer" className="flex min-h-0 min-w-0 flex-col border-s border-border">{evidence}</aside>)}
    </div>
  );
}
