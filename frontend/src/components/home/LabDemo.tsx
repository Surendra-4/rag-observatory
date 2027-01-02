import Link from "next/link";
import { CompareBars } from "@/components/charts/CompareBars";
import { indexName } from "@/components/charts/indexKinds";
import { WRAP } from "@/components/layout/wrap";
import { Figure } from "@/components/ui/Figure";
import libraryFile from "@/content/example/library.json";
import { versioned } from "@/lib/example/address";
import type { BasicKind } from "@/lib/lab/types";
import { EXAMPLE_LIBRARY_NOTE } from "@/lib/learn/example";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { learnHref } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { formatShare } from "@/lib/utils/format";
import { FOUND, FOUND_AS_SUGGESTED } from "./found";
import { Stage } from "./lab/Stage";
import { SAY, SPREAD, TITLE } from "./look";
import { Opens } from "./Opens";
import { Helped } from "@/components/learn/words";

const LESSON = LAB_GUIDE.find(({ id }) => id === "first-index")?.learn;
const KINDS = Object.keys(FOUND) as BasicKind[];

/**
 * The index lab on the home page: a visitor builds real indexes over the worked example, in their own browser. It opens with
 * its title, a map and one index to build; all the rest is a press away. Only these words come with the page. The lab itself is
 * fetched when someone gets near it.
 */
export function LabDemo() {
  return (
    <section id="lab" aria-labelledby="lab-title" className={cn(WRAP, "text-start")}>
      <div className="border-t border-border pb-14 pt-14 sm:pb-[4.75rem] sm:pt-[4.75rem]">
        <Stage vectors={versioned(libraryFile.vectors)}>
          <h2 id="lab-title" className={TITLE}>Try it here</h2>
          <p className={cn(SAY, "mt-[1.125rem] max-w-[21em]")}>{LESSON && <Helped text={LESSON} words={["vector-index"]} />} Build one over the passages of the example and see both, measured in your own browser.</p>
        </Stage>
        {/* In one column the last rule of the lab is right above this. */}
        <div className={cn(SPREAD, "mt-3 !gap-y-0 min-[56.3125rem]:mt-10 min-[56.3125rem]:border-t min-[56.3125rem]:border-border min-[56.3125rem]:pt-3")}>
          <p><Link href={learnHref("indexes")} className="link inline-flex min-h-11 items-center rounded text-[0.9375rem] font-semibold underline-offset-[6px]">{EXAMPLE_LIBRARY_NOTE.title}</Link></p>
          <Opens title="How much five kinds of index find">
            <Figure caption={`The share of the 10 nearest passages that each kind finds with its search settings at their lowest, on the five questions of the example. With the settings the lab suggests, each finds ${formatShare(FOUND_AS_SUGGESTED)} or more.`}>
              <CompareBars label="How much five kinds of index find" measure="share" rows={KINDS.map((kind) => ({ id: kind, kind, name: indexName(kind), value: FOUND[kind] }))} />
            </Figure>
          </Opens>
        </div>
      </div>
    </section>
  );
}
