"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { Note } from "@/components/ui/Note";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import type { Budget } from "@/lib/api/budget";
import { measuredOf } from "@/lib/evaluate/order";
import { room } from "@/lib/evaluate/room";
import { GROUPS, withCompany, type MetricGroup } from "@/lib/evaluate/words";
import { formatNumber, plural } from "@/lib/utils/format";
import { goTo, RoomPart } from "./RoomPart";
import { MetricCard } from "./MetricCard";
import { useRoom } from "./useRoom";

/** Calls to the chat model for one judged question: one writes the answer, one judges it for all of the judged metrics together. */
export const CALLS_A_JUDGED_QUESTION = 2;

const SAYS: Readonly<Record<MetricGroup["id"], string>> = {
  start: "What the search finds, and what it takes. None of these asks the chat model anything: tokens and cost are counted where an answer is written anyway.",
  search: "More ways to look at what was found, against the words you marked. None of these asks the chat model anything.",
  answer: "They look at the answer itself: its words, its vectors, its citations. An answer has to be written for that, which is one call to the chat model a question.",
  judged: "The chat model reads the question, the passages and the answer, and sorts what is said into statements. The formulas are those of RAGAS, a toolkit many people use; the instructions to the judge are this site’s own. So this is in the manner of RAGAS, and no RAGAS score.",
};

/** What the examples are about, until they are about a question of one's own. */
const THREE_MARKS = "The examples are all about one question with three marks. The search gave five passages: the filled ones hold a mark, and one mark was not found.";
const LEGEND: Readonly<Partial<Record<MetricGroup["id"], string>>> = { start: THREE_MARKS, search: THREE_MARKS };

/** Every metric with its card, in four groups. What is ticked is measured in the next run. */
export function WhatToMeasure() {
  const { ticked, runs, run, k, budget } = useRoom();
  const [open, setOpen] = React.useState<MetricGroup["id"]>("start");
  const chosen = new Set(withCompany(ticked));
  const offered = runs.answer?.offered;
  const shown = run.answer && run.answer.results.length > 0 ? run.answer : null;
  const measured = React.useMemo(() => (shown ? measuredOf(shown) : null), [shown]);
  return (
    <RoomPart
      id="measure" description="Tick what you want to know. Each metric says what it is, works out an example, and says what it leaves open."
      actions={<Button size="sm" variant="secondary" onClick={() => goTo("run")}>Go on to “Run it”</Button>}
    >
      <Tabs
        label="Kinds of metrics" active={open} onChange={(id) => setOpen(id as MetricGroup["id"])}
        tabs={GROUPS.map(({ id, title, metrics }) => { const n = metrics.filter((one) => chosen.has(one)).length; return { id, label: n ? `${title} (${n})` : title }; })}
      />
      {GROUPS.map(({ id, metrics }) => (
        <TabPanel key={id} id={id} active={open}>
          <p className="mt-5 max-w-[66ch] text-pretty text-fg-muted">{SAYS[id]}</p>
          {id === "judged" && <WhatJudgingTakes budget={budget} />}
          {!measured && LEGEND[id] && <p className="mt-3 max-w-[66ch] text-pretty text-fg-muted">{LEGEND[id]}</p>}
          <ul className="mt-6 divide-y divide-border border-b border-t border-b-border border-t-accent">
            {metrics.map((metric) => (
              <MetricCard
                key={metric} id={metric} k={k} ticked={chosen.has(metric)} onTick={(on) => room.tick(metric, on)}
                offered={!offered || offered.includes(metric)} run={measured} average={shown?.entry.averages[metric]}
              />
            ))}
          </ul>
        </TabPanel>
      ))}
      <p className="mt-4 text-fg-muted">{plural(chosen.size, "metric")} ticked, in all four groups together.</p>
    </RoomPart>
  );
}

/** In numbers, where one chooses: what a judged question costs, and how many an account can have in a day. */
function WhatJudgingTakes({ budget }: { budget: Budget | null }) {
  const yours = budget?.yours?.measuring;
  return (
    <Note className="mt-5 max-w-[44rem]">
      <p>
        A judged question takes {CALLS_A_JUDGED_QUESTION} calls: one writes the answer, and one judges it for all of these metrics at once. A pipeline that asks the chat model while it searches takes more.{" "}
        {budget?.why ? budget.why
          : yours ? `You have ${formatNumber(yours.of)} calls a day for measuring, which is enough for at most ${plural(Math.floor(yours.of / CALLS_A_JUDGED_QUESTION), "judged question")}. ${formatNumber(yours.left)} are left today.`
          : budget ? "This server sets no limit to them." : ""}
      </p>
      <p className="mt-2 text-fg-muted">So measure the search on all of your questions, and judge a few.</p>
    </Note>
  );
}
