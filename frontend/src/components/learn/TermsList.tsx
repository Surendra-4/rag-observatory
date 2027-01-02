import * as React from "react";
import Link from "next/link";
import { GLOSSARY, GLOSSARY_GROUPS } from "@/lib/learn/glossary";
import { learnHref } from "@/lib/learn/terms";
import { plural } from "@/lib/utils/format";
import { termsAnchor } from "./anchors";
import { Chapter } from "./Chapter";
import styles from "./learn.module.css";
import { LABEL } from "./Part";
import { saysTheSame, termsIn } from "./terms";

/** Every term by its names, each leading to its place in the glossary. They keep the addresses they had when the glossary stood here. */
export function TermsList() {
  return (
    <Chapter id="terms" line={<span id="glossary">What each of these {plural(Object.keys(GLOSSARY).length, "term")} means is in the <Link href={learnHref("glossary")} className="link">glossary</Link>.</span>}>
      <div className={styles.indent}>
        <div className="space-y-5 border-b border-t border-b-border border-t-accent py-5">
          {GLOSSARY_GROUPS.map(({ id: group, title }) => (
            <div key={group}>
              <p id={termsAnchor(group)} className={LABEL}>{title}</p>
              <ul aria-labelledby={termsAnchor(group)} className="mt-1 leading-[1.9]">
                {termsIn(group).map((id, i) => {
                  const { name, term, short } = GLOSSARY[id];
                  return (
                    <li key={id} id={id} className="inline">
                      {i > 0 && <span aria-hidden="true" className="text-fg-muted">{" · "}</span>}
                      <Link href={learnHref(id)} className="py-1 underline decoration-accent/40 underline-offset-4 hover:decoration-accent">{name}{!saysTheSame(id) && <>{" "}<span className="text-sm text-fg-muted">{short ?? term}</span></>}</Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </Chapter>
  );
}
