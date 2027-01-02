"use client";

import * as React from "react";
import { fileTitle } from "@/components/files/kinds";
import { NextRoom } from "@/components/layout/NextRoom";
import { Button } from "@/components/ui/Button";
import type { StepsSoFar } from "@/lib/api/steps";
import { useAsk } from "@/lib/ask/AskContext";
import { useAskAgain } from "./askAgain";
import { countsOf, summaryOf, type Making, type Standing } from "./steps/making";
import { StepsThread, TITLE } from "./steps/StepsThread";
import { withSources } from "./steps/throughAPipeline";

/** Why an earlier answer can come without its sources. */
const LET_GO = "Its sources are gone too. When a conversation gets long, those of its first answers go first, and earlier versions of this site kept only those of the last answer.";
/** Why an answer on the page can come without its steps. */
const NOT_KEPT = "The steps are not saved with an answer. They are here once it is written in this tab, until you ask the next question, open another conversation or reload the page.";

/** How the last answer was made, and what may be said of it. Null where there is nothing to tell. */
export function useMaking(): { title: string; making: Making; kept: boolean; searchOnly: boolean; /** The work got somewhere: the line is its counts. */ wentWell: boolean; /** The whole of it in a line. */ line: (cited: number) => string } | null {
  const { asked, answer, passages, busy, library } = useAsk();
  const searchOnly = asked?.mode === "passages";
  const [told, sources] = searchOnly ? [passages.steps, passages.results ?? []] : [answer.steps, answer.sources];
  const steps: StepsSoFar | null = React.useMemo(() => told && withSources(told, sources), [told, sources]);
  const sought = asked?.lookIn;
  // As many as there were when it was searched: files may come and go while the answer is read.
  const among = React.useMemo(
    // A pipeline can have passages of its own, and leave some out: then only the server knows.
    () => (steps?.narrowed ? steps.narrowed.searched : steps && library ? library.filter((d) => !sought || d.doc_id === sought).reduce((sum, d) => sum + d.chunk_count, 0) : null),
    [steps, sought],
  );
  if (!asked) return null;
  const written = answer.state === "done" && answer.answer !== "";
  const there = searchOnly ? passages.results !== null : written;
  if (!steps && !busy && !there) return null;

  const failed = !searchOnly && answer.state === "error";
  const standing: Standing = busy ? "running" : answer.cutOff ? "broken" : answer.state === "error" ? "refused" : answer.cutShort === "stopped" ? "stopped" : "over";
  const making: Making = { question: asked.question, steps, standing };
  const kept = steps !== null || busy;
  // The counts are for work that got somewhere. Where it did not, the sentence says why.
  const wentWell = !!steps?.merge.ran && !failed && (searchOnly || !steps.prompt || steps.prompt.ran);
  return {
    title: searchOnly ? "How this search was made" : busy || written ? "How this answer was made" : "How this question was handled",
    making, kept, searchOnly, wentWell,
    line: (cited) => (!kept ? "Its steps were not kept." : wentWell ? countsOf(steps, { among, cited, searchOnly }) : summaryOf(making, failed)),
  };
}

/**
 * The last answer step by step, live while it is being made. Where none came of it, what happened to the question.
 * `cited`: the numbers of the passages the answer cites.
 */
export function HowItWasMade({ cited, onShow, onOpened, onAsked }: { cited: number[]; onShow: (passage: number) => void; onOpened: (open: boolean) => void; onAsked: () => void }) {
  const { asked, answer, passages, busy, thread, library } = useAsk();
  const made = useMaking();
  if (!made) return <p className="text-balance text-[0.9375rem] text-fg-muted">{asked ? "Nothing was done for this question yet." : "Ask a question, and the steps that made its answer appear here."}</p>;
  if (!made.kept) return <><h2 className={TITLE}>{made.title}</h2><NotKept turn={thread.length} onAsked={onAsked} /></>;
  // What comes after the steps: the same file, cut another way. The file of the first passage that is cited, or else of the first one.
  const from = (made.searchOnly ? passages.results ?? [] : answer.sources)[(cited[0] ?? 1) - 1]?.doc_id;
  const file = !busy && made.wentWell ? library?.find((d) => d.doc_id === from) : undefined;
  return (
    <StepsThread
      title={made.title} {...made.making} searchOnly={made.searchOnly} metrics={answer.metrics} onShow={busy ? undefined : onShow} onOpen={onOpened} walk
      summary={!busy && made.wentWell ? made.line(cited.length) : null}
      after={file && <NextRoom href={`/files/${encodeURIComponent(file.doc_id)}?cut=try`} className="mt-5">try another cut of <bdi>{fileTitle(file.document_name)}</bdi></NextRoom>}
    />
  );
}

/** For an answer from before: why there are no steps, and the way to have them, which is to ask again. */
export function NotKept({ turn, letGo, onAsked }: { turn: number; /** Its sources are gone as well. */ letGo?: boolean; onAsked: () => void }) {
  const askAgain = useAskAgain(onAsked);
  return (
    <div className="mt-3 max-w-[50ch]">
      <p className="text-[0.9375rem] leading-[1.4375rem] text-fg-muted">{NOT_KEPT}</p>
      {letGo && <p className="mt-3 text-[0.9375rem] leading-[1.4375rem] text-fg-muted">{LET_GO}</p>}
      {askAgain && <Button variant="secondary" size="sm" className="mt-4" onClick={() => askAgain(turn)}>Ask again</Button>}
    </div>
  );
}
