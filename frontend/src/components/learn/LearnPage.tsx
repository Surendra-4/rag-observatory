import * as React from "react";
import { PageHeader } from "@/components/ui/Page";
import { ANSWER_STEPS, FILE_STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { CHAPTERS_PART, LINE, SECTIONS } from "./anchors";
import { Contents } from "./Contents";
import { ChapterList } from "./course/ChapterList";
import { Experiments } from "./Experiments";
import { Kinds } from "./Kinds";
import { LeadOn } from "./LeadOn";
import { Steps } from "./Steps";
import { TermsList } from "./TermsList";
import { WhereNext } from "./WhereNext";

const PARTS = [CHAPTERS_PART, ...SECTIONS];

/**
 * The room "How it works": the contents of the course, and after them everything the site does, step by step, with the way to the
 * chapter that tells it. The server draws it, for everyone alike. Only what depends on who reads runs in the browser. `plate` is its
 * engraving.
 */
export function LearnPage({ plate }: { plate?: React.ReactNode }) {
  return (
    <>
      <PageHeader title="How it works" description={LINE} plate={plate} />
      <div className="xl:grid xl:grid-cols-[15rem_minmax(0,1fr)] xl:gap-x-14">
        <Contents parts={PARTS} />
        <div className="min-w-0 space-y-20">
          <ChapterList />
          <Steps section="file" line={TWO_HALVES.file} steps={FILE_STEPS} />
          <Steps section="question" line={TWO_HALVES.question} steps={ANSWER_STEPS} />
          <Kinds />
          <Experiments />
          <TermsList />
          <WhereNext />
        </div>
      </div>
      <LeadOn />
    </>
  );
}
