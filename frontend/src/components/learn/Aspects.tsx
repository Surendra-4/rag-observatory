import * as React from "react";
import { ASPECTS, type Aspect } from "@/lib/learn/indexes";

/** Something to say about each of the four aspects an index is judged by. */
export function Aspects({ of }: { of: (aspect: Aspect) => React.ReactNode }) {
  return (
    <dl className="divide-y divide-border border-y border-border">
      {(Object.keys(ASPECTS) as Aspect[]).map((aspect) => (
        <div key={aspect} className="grid gap-x-4 py-2 sm:grid-cols-[6rem_minmax(0,1fr)]">
          <dt className="font-semibold">{ASPECTS[aspect]}</dt>
          <dd>{of(aspect)}</dd>
        </div>
      ))}
    </dl>
  );
}
