import * as React from "react";
import Link from "next/link";
import { IndexMark } from "@/components/charts/IndexTag";
import { FAMILIES } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { chapterName } from "@/lib/learn/addresses";
import { FAMILY_WORDS, INDEXES, SETTINGS } from "@/lib/learn/indexes";
import { learnHref } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { indexAnchor, settingAnchor } from "./anchors";
import { Chapter } from "./Chapter";
import styles from "./learn.module.css";
import { LABEL } from "./Part";
import { explainedAt } from "./kindSettings";

/**
 * The kinds of index at a glance, by the idea they rest on, with their settings. A chapter tells all of them. They keep the
 * addresses they had here, so that an old link finds the way on where no script passes it on.
 */
export function Kinds() {
  return (
    <Chapter id="kinds" line={<span id="indexes">How each one searches, what it misses and what its settings do is told in the chapter <Link href={learnHref("indexes")} className="link">{chapterName("vector-indexes")}</Link>.</span>}>
      <ul aria-label="Every kind" className={cn(styles.overview, styles.indent, "border-b border-t border-b-border border-t-accent py-5")}>
        {FAMILIES.map(({ id, kinds }) => (
          <li key={id}>
            <h3 className={LABEL}>{FAMILY_WORDS[id].heading}</h3>
            <ul className="mt-1 space-y-1.5">{kinds.map((kind) => <Kind key={kind} kind={kind} />)}</ul>
          </li>
        ))}
      </ul>
    </Chapter>
  );
}

function Kind({ kind }: { kind: IndexKind }) {
  const { name, term } = INDEXES[kind];
  const settings = explainedAt(kind);
  return (
    <li id={indexAnchor(kind)}>
      <Link href={learnHref(indexAnchor(kind))} className="group inline-flex min-h-8 items-center gap-2 leading-snug underline-offset-4 hover:underline max-sm:min-h-11">
        <IndexMark kind={kind} /><span>{name} <span className="text-sm text-fg-muted">{term}</span></span>
      </Link>
      {settings.length > 0 && (
        <ul aria-label={`Settings of ${name}`} className="ps-6 text-sm leading-7 text-fg-muted">
          {settings.map((key, i) => <li key={key} id={settingAnchor(key)} className="inline">{i > 0 && " · "}<Link href={learnHref(settingAnchor(key))} className="py-[3px] underline decoration-border-strong decoration-1 underline-offset-4 hover:text-fg">{SETTINGS[key].label}</Link></li>)}
        </ul>
      )}
    </li>
  );
}
