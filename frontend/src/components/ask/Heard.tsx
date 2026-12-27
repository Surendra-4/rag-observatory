"use client";

import * as React from "react";
import { useAsk } from "@/lib/ask/AskContext";
import { useLong } from "@/components/ui/useLong";
import { withoutCitations } from "@/lib/utils/citations";
import { plural } from "@/lib/utils/format";
import { STOPS_EARLY } from "./AnswerCard";
import { citedIn, type Exchange } from "./exchange";

/** How long the lines stay after the last of them. Somebody who reads through the page would come upon the answer twice. */
const KEPT_MS = 10_000;

/** The end of a sentence that has another one, or a new line, after it. A few scripts leave no space there. */
const ENDS = /[.!?…]["”’)]?\s+(?=\S)|[。！？؟۔।]\s*(?=\S)|\n+/g;

/** `text` in sentences. The last one is left out until the text is `whole`: it may still grow. */
export function sentencesOf(text: string, whole: boolean): string[] {
  const sentences: string[] = [];
  let from = 0;
  for (const { 0: end, index } of text.matchAll(ENDS)) {
    sentences.push(text.slice(from, index + end.length));
    from = index + end.length;
  }
  if (whole) sentences.push(text.slice(from));
  return sentences.map((sentence) => sentence.trim()).filter(Boolean);
}

/**
 * What a screen reader is told while an answer comes: each sentence once, as soon as it is whole. The answer on the page itself
 * is no live region, since its last words change with every word that arrives, and they would be read from the start each time.
 * What went wrong is not in here: it is an alert where it stands.
 *
 * It is on the page before the first question, or its first lines would not be announced.
 */
export function Heard({ exchange }: { exchange: Exchange | undefined }) {
  const { conversation, answer, passages, busy } = useAsk();
  const turn = conversation?.turns.at(-1)?.id;
  /** The question whose answer came while this page was looking on. One that was opened from the list is there to read, and is not announced. */
  const [told, setTold] = React.useState<string>();
  if (told !== turn && (busy || told)) setTold(busy ? turn : undefined);
  React.useEffect(() => {
    if (busy || !told) return;
    const timer = window.setTimeout(() => setTold(undefined), KEPT_MS);
    return () => window.clearTimeout(timer);
  }, [busy, told]);

  /** How far it is, by how much of it has come. When that stays the same for long, it is said once. */
  const slow = useLong(`${turn} ${answer.sources.length} ${answer.answer.length}`) && busy;

  const lines = exchange && told && told === turn ? linesOf(exchange, answer, passages) : [];
  if (slow && lines.length) lines.push(["long", "This takes longer than usual."]);
  return <div role="log" aria-label="The answer as it comes" className="sr-only">{lines.map(([key, line]) => <p key={key} dir="auto">{line}</p>)}</div>;
}

type Asking = Pick<ReturnType<typeof useAsk>, "answer" | "passages">;

/** Each line with a name of its own: one that stands there already is not said again. */
function linesOf(exchange: Exchange, answer: Asking["answer"], passages: Asking["passages"]): Array<readonly [string, string]> {
  const lines: Array<readonly [string, string]> = [["search", "Looking through your files."]];
  if (exchange.mode === "passages") {
    if (passages.results) lines.push(["found", `The search is over. ${passages.results.length ? `${plural(passages.results.length, "passage")} matched.` : "Nothing matched."}`]);
    return lines;
  }
  if (answer.asksAgainAt) lines.push([`again ${answer.asksAgainAt}`, "There is no call to the chat model free right now. Your question goes again by itself, unless you press Stop."]);
  if (answer.state === "error") return lines;
  if (answer.sources.length || answer.answer) lines.push(["write", "Writing the answer."]);
  const done = answer.state === "done";
  sentencesOf(withoutCitations(answer.answer), done).forEach((sentence, i) => lines.push([`${i}`, sentence]));
  if (done) lines.push(["end", !answer.answer ? `${answer.cutOff ? "The connection broke" : "You stopped it"} before its first word.` : answer.cutShort ? `It ends here. ${STOPS_EARLY[answer.cutShort]}` : wholeOf(citedIn(exchange).length)]);
  return lines;
}

const wholeOf = (cited: number): string => (cited ? `That is the whole answer. It cites ${plural(cited, "passage")}.` : "That is the whole answer.");
