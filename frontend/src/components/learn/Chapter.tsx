import * as React from "react";
import Link from "next/link";
import { ArrowRightIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import { SECTIONS, type SectionId } from "./anchors";
import styles from "./learn.module.css";
import { SECTION } from "./SectionTitle";

/** A part of the page: its title under a rule, a line on what it is about, what is in it, and the way to the next. */
export function Chapter({ id, line, children }: {
  id: SectionId;
  line?: React.ReactNode;
  children: React.ReactNode;
}) {
  const at = SECTIONS.findIndex((section) => section.id === id);
  const { title } = SECTIONS[at];
  const next = SECTIONS.at(at + 1);
  return (
    <section id={id} aria-label={title} tabIndex={-1} className={cn(styles.chapter, SECTION)}>
      <div className="mb-9 border-t border-accent pt-5">
        <h2 className="font-display text-[1.75rem] font-normal leading-tight tracking-[-0.012em] sm:text-[2.125rem]">{title}</h2>
        {line && <p className="reading mt-1.5 text-fg-muted">{line}</p>}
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
