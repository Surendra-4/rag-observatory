"use client";

import { Checkbox } from "@/components/ui/Checkbox";
import { LAB_GUIDE, type Experiment } from "@/lib/learn/guide";
import { cn } from "@/lib/utils/cn";
import { experimentAnchor } from "./anchors";
import { Chapter, OpenAll } from "./Chapter";
import styles from "./learn.module.css";
import { Lesson } from "./Lesson";
import { InOrder, Part, SeeLink, signUpFor } from "./Part";
import { putStripAway, tick, useProgress } from "./progress";
import { useOpened, type Arrival } from "./useArrival";
import { useVisitor } from "./useVisitor";

/** The lab guide: what to do, what to notice, and a tick for each one done, kept in this browser. Without an account there is nothing to tick yet. */
export function Experiments({ arrival }: { arrival: Arrival }) {
  const visitor = useVisitor();
  const { done, next, stripAway } = useProgress();
  // The next one is open when the page comes up. After that only the reader opens and closes them: ticking one moves nothing.
  const [open, set] = useOpened("experiments", LAB_GUIDE.map(({ id }) => id), next ? [next.id] : [], experimentAnchor, arrival);
  const allOpen = open.length === LAB_GUIDE.length;
  return (
    <Chapter
      id="experiments"
      line={visitor ? "To do with files of your own, once you have an account." : <span role="status">{done.length} of {LAB_GUIDE.length} done, kept in this browser.</span>}
      action={<OpenAll what="step" open={allOpen} onPress={() => LAB_GUIDE.forEach(({ id }) => set(id, !allOpen))} />}
    >
      <ol>
        {LAB_GUIDE.map((experiment, i) => (
          <Lesson
            key={experiment.id} anchor={experimentAnchor(experiment.id)} n={i + 1} name={experiment.title} lead={experiment.learn} done={done.includes(experiment.id)}
            open={open.includes(experiment.id)} onOpenChange={(on) => set(experiment.id, on)}
          >
            <ToDo experiment={experiment} />
          </Lesson>
        ))}
      </ol>
      {!visitor && (
        <div className={cn(styles.indent, "mt-10 max-w-[var(--measure)] border-t border-border pt-4")}>
          <Checkbox className="w-fit" label="Show the next experiment in Ask and Indexes" checked={!stripAway} onChange={(shown) => putStripAway(!shown)} />
        </div>
      )}
    </Chapter>
  );
}

function ToDo({ experiment: { id, room, steps, notice } }: { experiment: Experiment }) {
  const visitor = useVisitor();
  const { done } = useProgress();
  return (
    <>
      <Part title="What to do">
        <InOrder steps={steps} />
        <SeeLink own={{ href: room.href, text: `Go to ${room.name}` }} visitor={signUpFor(room.href, "Sign up to do this")} />
      </Part>
      <Part title="What to notice" runIn><p>{notice}</p></Part>
      {!visitor && <Checkbox className="w-fit font-semibold" label="I have done this" checked={done.includes(id)} onChange={(on) => tick(id, on)} />}
    </>
  );
}
