"use client";

import * as React from "react";
import { MergeDetail } from "@/components/ask/steps/searchDetails";
import { detailOf } from "@/components/ask/steps/StepsThread";
import { THREAD, linesOf, type Line, type ThreadStepId } from "@/components/ask/steps/making";
import { passagesIn } from "@/components/ask/steps/prompt";
import { NotRunWords, Notes, pillOf } from "@/components/ask/steps/words";
import { FileName } from "@/components/files/FileName";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { StepPart, Thread, ThreadStep } from "@/components/ui/Thread";
import { EXAMPLE_ANSWER_LOOK, EXAMPLE_NOT_RUN, EXAMPLE_WHAT, exampleLines } from "@/lib/learn/example";
import { STEPS } from "@/lib/learn/steps";
import type { Answered } from "./answered";
import { arriving } from "./arriving";
import { REMARKS } from "./remarks";
import { StepMap } from "./StepMap";
import { TwoSearches } from "./TwoSearches";

/** What a step does, in one sentence. The answer needs one more, because no model wrote it. */
const About = ({ id }: { id: ThreadStepId }) => (
  <div className="max-w-[50ch] space-y-2">
    <p>{EXAMPLE_WHAT[id] ?? STEPS[id].what}</p>
    {id === "answer" && <p className="text-fg-muted"><span className="font-semibold text-fg">What to look at.</span> {EXAMPLE_ANSWER_LOOK}</p>}
  </div>
);

/** What came of a step. A title in it is set as one, or "best from From the Earth to the Moon" would stumble. */
const lineWithTitle = ({ said, parts }: Line): React.ReactNode => (parts ? <>{parts[0]}<cite className="font-display"><FileName name={parts[1]} /></cite>{parts[2]}</> : said);

/**
 * How the answer on the home page was made: the steps of the Ask room, on the example. The two last steps say what is different here: no chat model was asked.
 */
export function ExampleThread({ labelledBy, asked, turn, onShow }: {
  /** The id of what is its title on the page, where there is one. */
  labelledBy?: string;
  asked: Answered;
  /** How many questions were asked before this one. */
  turn: number;
  /** Opens a passage on the card of the example. */
  onShow: (passage: number) => void;
}) {
  const [merge, setMerge] = React.useState(false);
  const { question, steps } = asked;
  const lines = linesOf({ question, steps, standing: "over" });
  const own: Partial<Record<ThreadStepId, string>> = exampleLines(steps);
  const { messages } = steps.prompt;

  const detail = (id: ThreadStepId): React.ReactNode => {
    switch (id) {
      case "merge": return (
        <>
          <p className="max-w-[56ch] font-display text-xl leading-snug">{REMARKS[asked.id]}</p>
          <TwoSearches asked={asked} />
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <p className="max-w-[34ch]"><b>{STEPS.merge.name}</b> {STEPS.merge.what.charAt(0).toLowerCase()}{STEPS.merge.what.slice(1)}</p>
            <Button variant="secondary" size="sm" aria-expanded={merge} onClick={() => setMerge(!merge)}>
              {merge ? "Hide how they were merged" : `See how all ${steps.merge.passages.length} were merged`}
            </Button>
          </div>
          {merge && <MergeDetail steps={steps} onShow={onShow} />}
        </>
      );
      case "prompt": return (
        <StepPart title="What a chat model would be given" aside="The passages are marked">
          <div className="space-y-3">
            {messages.map(({ role, content }) => <CodeBlock key={role} label={role === "system" ? "System message" : "User message"} text={content} marks={passagesIn(content, steps)} />)}
          </div>
        </StepPart>
      );
      case "answer": return null; // what it says of itself above is all there is
      case "second_reading": return <><p className="max-w-[50ch] text-pretty font-semibold">It is on in this example. On a server it is off until the admin turns it on.</p>{detailOf(id, { steps, onShow }, null)}</>;
      default: return detailOf(id, { steps, onShow }, null, () => <StepMap asked={asked} />);
    }
  };

  return (
    <NotRunWords.Provider value={EXAMPLE_NOT_RUN}><Thread {...(labelledBy ? { labelledBy } : { title: "How this answer was made" })}>
      {THREAD.map((id, i) => {
        return (
          <ThreadStep
            key={id} id={id} n={i + 1} name={STEPS[id].name} {...pillOf(id)}
            result={<span key={turn} {...arriving(turn, i, "inline-block")}>{own[id] ?? lineWithTitle(lines[id])}</span>}
            about={id === "merge" ? undefined : <About id={id} />}
          >
            <div key={turn} {...arriving(turn, i, "max-w-3xl space-y-5")}>
              {detail(id)}
              {(id !== "merge" || merge) && <Notes id={id} example />}
            </div>
          </ThreadStep>
        );
      })}
    </Thread></NotRunWords.Provider>
  );
}
