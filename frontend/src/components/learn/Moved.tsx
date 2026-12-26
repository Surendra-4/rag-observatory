import Link from "next/link";
import { ArrowRightIcon, CheckIcon } from "@/components/ui/icons";
import { Numeral } from "@/components/ui/Numeral";
import { chapterName, type ChapterSlug } from "@/lib/learn/addresses";
import { learnHref } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import styles from "./learn.module.css";
import { LEAD, NAME } from "./Part";

/**
 * A step or an experiment that a chapter tells, in its place among the others: what it does, and the way to it. It keeps the
 * address it had here, so that an old link finds the way on where no script passes it on.
 */
export function Moved({ anchor, n, name, lead, done, chapter }: { anchor: string; n: number; name: string; lead: string; done?: boolean; chapter: ChapterSlug }) {
  return (
    <li id={anchor} tabIndex={-1} className={cn(styles.entry, "focus:outline-none")}>
      <Numeral n={n} arabic className={cn(styles.mark, "text-[1.375rem] leading-8")} />
      <div className={cn(styles.head, "flex flex-wrap items-center gap-x-3 gap-y-1")}>
        <h3 className={cn(NAME, "min-w-0")}>{name}</h3>
        {done && <span className="inline-flex items-center gap-1 text-sm font-semibold text-success"><CheckIcon />Done<span className="sr-only">.</span></span>}
      </div>
      <p className={LEAD}>{lead}</p>
      <p><Link href={learnHref(anchor)} className="link mt-1.5 inline-flex min-h-9 items-center gap-1.5 max-sm:min-h-11">In the chapter “{chapterName(chapter)}”<ArrowRightIcon /></Link></p>
    </li>
  );
}
