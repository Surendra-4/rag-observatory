"use client";

import Link from "next/link";
import { Checkbox } from "@/components/ui/Checkbox";
import { ArrowRightIcon } from "@/components/ui/icons";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { learnHref } from "@/lib/learn/terms";
import { experimentAnchor } from "../anchors";
import { tick, useProgress } from "../progress";
import { useVisitor } from "../useVisitor";

/** Marks an experiment as done, in this browser, and then leads to the next. Someone without an account has nothing to tick yet. */
export function Tick({ id }: { id: string }) {
  const { done, next } = useProgress();
  const visitor = useVisitor();
  if (visitor) return null;
  const ticked = done.includes(id);
  return (
    <>
      <Checkbox className="w-fit font-semibold" label="I have done this" checked={ticked} onChange={(on) => tick(id, on)} />
      <p role="status" className={ticked ? "mt-2" : undefined}>
        {ticked && (next
          ? <Link href={learnHref(experimentAnchor(next.id))} className="link inline-flex min-h-11 items-center gap-1.5">Next, experiment {LAB_GUIDE.indexOf(next) + 1} of {LAB_GUIDE.length}: {next.title}<ArrowRightIcon /></Link>
          : `All ${LAB_GUIDE.length} experiments are done.`)}
      </p>
    </>
  );
}
