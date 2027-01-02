"use client";

import * as React from "react";
import Link from "next/link";
import { Length } from "@/components/ask/Length";
import { intoView } from "@/components/citations/intoView";
import { Button } from "@/components/ui/Button";
import { keepForLater } from "@/lib/ask/pendingQuestion";
import { roomFor } from "@/lib/ask/question";
import { cn } from "@/lib/utils/cn";
import { composing } from "@/lib/utils/composing";
import { sameAs, useAsked, type Choice } from "./asked";
import { RoomLink, useSignedIn } from "./WayIn";
import { WholeQuestions } from "./WholeQuestions";

/** A question of the visitor's own. It is kept until they are in; one of the example's is answered on the card at the top. */
export function OwnQuestion() {
  const signedIn = useSignedIn();
  const { questions, ask, read } = useAsked();
  const [text, setText] = React.useState("");
  const [said, setSaid] = React.useState<"own" | "kept" | null>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);

  // What is kept for later is sent as it is: one that is too long would be refused then.
  const room = roomFor("question", text);
  /** Answers one of the five on the card at the top, at reading size. */
  const answer = (choice: Choice) => {
    setSaid(null);
    read();
    ask(choice);
    const card = document.getElementById("example");
    card?.focus({ preventScroll: true });
    intoView(card, "start");
  };
  const submit = () => {
    const question = text.trim();
    if (!question || room.refusal) return field.current?.focus();
    const known = sameAs(question, questions);
    if (!known) return setSaid(!signedIn && keepForLater(question) ? "kept" : "own");
    answer(known);
  };
  return (
    <form role="search" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <label htmlFor="own-question" className="text-[0.9375rem] font-semibold">Your question</label>
      <div className="mt-2 flex items-stretch gap-3 max-sm:flex-col">
        {/* It grows with the question, so that all of it can be read on a phone: the same words, unseen, make its room. The ring
            lies on the edge of the box, as on every field: further off, the two would be a double line. */}
        <span className={cn("field grid min-w-0 flex-1 !p-0 [&>*]:col-start-1 [&>*]:row-start-1 [&>*]:px-4 [&>*]:py-[0.8125rem] [&>*]:leading-6", room.refusal ? "!border-danger" : "focus-within:border-accent")}>
          <span aria-hidden="true" className="invisible whitespace-pre-wrap break-words">{text}{" "}</span>
          <textarea
            ref={field} id="own-question" rows={1} value={text} dir="auto" autoComplete="off" enterKeyHint="send" placeholder="What do you want to know from them?"
            aria-invalid={!!room.refusal || undefined} aria-describedby={room.count ? "own-question-length" : undefined}
            onChange={(e) => { setText(e.target.value); setSaid(null); }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || composing(e)) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
            className={cn("w-full min-w-0 resize-none overflow-hidden break-words rounded bg-transparent outline-offset-0 placeholder:text-fg-muted", room.refusal && "!outline-danger")}
          />
        </span>
        {/* Beside the last line, as in Ask: next to a long question it would else be as tall as that. */}
        <Button type="submit" variant="ask" size="lg" className="sm:self-end">Ask</Button>
      </div>
      <Length id="own-question-length" {...room} className="mt-2" />
      {!signedIn && !said && <p className="mt-2 text-sm text-fg-muted [[data-signed-in]_&]:hidden">Without an account, the example’s five questions are answered here.</p>}
      <p role="status" className={said ? "mt-4 leading-relaxed" : undefined}>
        {said && "Only the example’s five questions are answered here. Press one:"}
      </p>
      {said && (
        <>
          <WholeQuestions label="Questions that work here" questions={questions} chosen="" onChoose={answer} className="mt-3" />
          <p className="mt-4 leading-relaxed">
            {signedIn
              ? <><Link href="/ask" className="link">Ask your own files</Link> anything.</>
              // On to Ask, where the question that is kept stands in the box.
              : <><RoomLink room="/ask" className="link">Load your own files</RoomLink> to ask yours. That takes an account, which costs nothing.{said === "kept" && " Your question is kept for you until then."}</>}
          </p>
        </>
      )}
    </form>
  );
}
