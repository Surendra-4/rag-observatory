"use client";

import * as React from "react";
import Link from "next/link";
import { SampleFile } from "@/components/ingest/SampleFile";
import { Contents } from "@/components/learn/Contents";
import { Helped } from "@/components/learn/words";
import { Button, buttonClass } from "@/components/ui/Button";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";
import { useAsk } from "@/lib/ask/AskContext";
import { room, type Way } from "@/lib/evaluate/room";
import { plural } from "@/lib/utils/format";
import { Compare } from "./Compare";
import { Results } from "./Results";
import { goTo, keepFocus, PARTS } from "./RoomPart";
import { RunIt } from "./RunIt";
import { Sheets, type Opened } from "./Sheets";
import { TestQuestions } from "./TestQuestions";
import { useRoom } from "./useRoom";
import { WhatToMeasure } from "./WhatToMeasure";

/**
 * Where a person measures their pipeline: with test questions of their own, on the metrics they choose. One page of parts in the
 * order of the work. The state is that of lib/evaluate/room.ts, which outlasts a look at another room.
 */
export function EvaluateRoom() {
  const { said } = useRoom();
  const [opened, setOpened] = React.useState<Opened | null>(null);
  React.useEffect(() => { void room.load(); }, []);
  const make = (way: Way) => { if (way !== "suggested") setOpened({ way }); };
  return (
    <>
      <PageHeader
        title="Evaluate"
        description="Ask your pipeline questions whose answers you know, and see what it finds, what it misses and what it takes."
        actions={<MainAction onWrite={() => make("by_hand")} />}
      />
      <p role="status" className="sr-only">{said}</p>
      {/* The list is as narrow as in the Indexes room: the results want the width. */}
      <div className="xl:grid xl:grid-cols-[12rem_minmax(0,1fr)] xl:gap-x-12">
        <Contents parts={PARTS} numbered />
        <div className="min-w-0 space-y-14">
          <FirstVisit />
          <TestQuestions onChoose={make} onEdit={(question) => setOpened({ way: "by_hand", question })} quiet={opened !== null} />
          <WhatToMeasure />
          <RunIt onWrite={() => make("by_hand")} />
          <Results />
          <Compare />
        </div>
      </div>
      {/* The button that opened one can be gone with the first question. */}
      <Sheets opened={opened} onClose={() => { setOpened(null); keepFocus("test-questions"); }} />
    </>
  );
}

/** Until there is a test question: the one thing to do first, and what is there after it. The button for it is at the top. */
function FirstVisit() {
  const { sets, open } = useRoom();
  const { library } = useAsk();
  if (!library || sets.answer === null || (open.id !== null && open.answer === null) || open.answer?.questions.length) return null;
  return (
    <Note title={library.length ? "Start with one test question" : "Start by adding a file"} className="max-w-[44rem]">
      <p>{library.length ? "Write a question and mark its answer in a file." : "A test question is one whose answer is in your files."} <Helped text="Run it, and you see whether that passage was found, and how high." words={["chunk"]} /></p>
      {!library.length && <SampleFile className="mt-3" />}
    </Note>
  );
}

/** The one main action of the room: the next step of the work. */
function MainAction({ onWrite }: { onWrite: () => void }) {
  const { sets, open } = useRoom();
  const { library } = useAsk();
  const n = open.answer?.questions.length ?? 0;
  // What comes next is known once the questions are. Until then the button has its room, and says nothing that may be wrong.
  const known = !!sets.error || (sets.answer !== null && (open.id === null || open.answer !== null || !!open.error));
  if (!known) return <Button aria-hidden="true" tabIndex={-1} className="invisible">Write a test question</Button>;
  if (library && !library.length && !n) return <Link href="/files" className={buttonClass()}>Add a file</Link>;
  if (!n) return <Button onClick={onWrite}>Write a test question</Button>;
  return <Button onClick={() => goTo("run")}>Measure {plural(n, "question")}</Button>;
}
