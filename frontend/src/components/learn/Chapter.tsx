import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { ArrowRightIcon } from "@/components/ui/icons";
import { Numeral } from "@/components/ui/Numeral";
import { Swap } from "@/components/ui/Swap";
import { cn } from "@/lib/utils/cn";
import { SECTIONS, type SectionId } from "./anchors";
import styles from "./learn.module.css";
import { SECTION } from "./SectionTitle";

/** A part of the page: its number and title under a rule, a line on what it is about, what is in it, and the way to the next. */
export function Chapter({ id, line, action, children, className }: {
  id: SectionId;
  line?: React.ReactNode;
  /** Beside the title, such as what opens everything in it. */
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const at = SECTIONS.findIndex((section) => section.id === id);
  const { title } = SECTIONS[at];
  const next = SECTIONS.at(at + 1);
  return (
    <section id={id} aria-label={title} tabIndex={-1} className={cn(styles.chapter, SECTION, className)}>
      <div className="mb-9 border-t border-accent pt-5">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <Numeral n={at + 1} className="text-[1.75rem] leading-tight max-sm:-me-1 sm:w-9 sm:text-[2rem]" />
          <h2 className="min-w-0 flex-1 font-display text-[1.75rem] font-normal leading-tight tracking-[-0.012em] sm:text-[2.125rem]">{title}</h2>
          {action}
        </div>
        {line && <div className={styles.indent}><p className="reading mt-1.5 text-fg-muted">{line}</p></div>}
      </div>
      {children}
      {next && (
        <p className={cn(styles.indent, "mt-12")}>
          <Link href={`#${next.id}`} className="group inline-flex min-h-11 items-baseline gap-2.5 rounded">
            <span className="text-fg-muted">Next</span>
            <span className="font-display text-xl text-accent-text underline decoration-accent/40 decoration-1 underline-offset-[5px] group-hover:decoration-accent">{next.title}</span>
            <ArrowRightIcon className="relative top-0.5 text-accent-text transition-transform duration-200 group-hover:translate-x-1" />
          </Link>
        </p>
      )}
    </section>
  );
}

/** Opens and closes everything that folds in a part of the page. `what` is one of them: "step", "kind". */
export function OpenAll({ what, open, onPress }: { what: string; open: boolean; onPress: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onPress} className="-me-4 ms-auto">
      <Swap end show={open ? "close" : "open"} labels={{ open: `Open every ${what}`, close: `Close every ${what}` }} />
    </Button>
  );
}
