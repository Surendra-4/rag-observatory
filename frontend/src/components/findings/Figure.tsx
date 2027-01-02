import * as React from "react";
import { Figure } from "@/components/ui/Figure";
import { Held } from "@/components/ui/Arrow";
import { ChevronIcon } from "@/components/ui/icons";
import { WhenNear } from "@/components/ui/WhenNear";
import { CAPTION } from "./sizes";

type Props = {
  /** Its place among those of its kind: figures and tables are counted each on their own. */
  n: number;
  title: string;
  /** The sentence that says what to see in it. */
  caption?: React.ReactNode;
  children: React.ReactNode;
};

/** A chart under its name, and then its number with the sentence that says what to see in it. */
export function ChartFigure({ n, title, caption, children }: Props) {
  return (
    <Figure n={n} caption={caption} className="[&_figcaption_em]:not-italic">
      <p className="mb-3 max-w-[var(--measure)] font-semibold">{title}</p>
      {children}
    </Figure>
  );
}

/** A table under its number and its name, as books have it. One that is `folded` is only those, and what it holds ("26 rows"), until someone opens it. */
export function TableFigure({ n, title, caption, folded, children }: Props & { folded?: string | false }) {
  const id = React.useId();
  const head = (
    <>
      <span className="block max-w-[var(--measure)]">
        <span className="font-display text-[1.0625rem]">Table {n}.</span> <span id={id} className="font-semibold">{title}</span>
        {folded && <Held><ChevronIcon className="ms-1.5 inline-block align-[-0.2em] text-accent-text transition-transform group-open:rotate-180" /></Held>}
      </span>
      {(folded || caption) && <span className={`${CAPTION} mt-1 block`}>{folded && <>A table of {folded}.{caption && " "}</>}{caption}</span>}
    </>
  );
  if (folded) {
    return (
      <figure aria-labelledby={id}>
        <details className="group border-y border-border py-5">
          <summary className="!block w-full hover:text-accent-text">{head}</summary>
          <div className="mt-5"><WhenNear>{children}</WhenNear></div>
        </details>
      </figure>
    );
  }
  return (
    <figure aria-labelledby={id}>
      <figcaption className="mb-4">{head}</figcaption>
      {children}
    </figure>
  );
}
