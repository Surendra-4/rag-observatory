"use client";

import * as React from "react";
import { FRAME } from "@/components/ask/steps/QuestionMap";
import { notArrived } from "@/components/ask/steps/useDrawnMap";
import { LoadingMap } from "@/components/lab/map/Blank";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { TermPill } from "@/components/ui/Term";
import { StepPart } from "@/components/ui/Thread";
import type { Projection } from "@/lib/lab/pca";
import { termOf } from "@/lib/learn/terms";
import type { Answered } from "./answered";

type Drawn = { SearchMap: typeof import("./lab/SearchMap").SearchMap; projection: Projection };

/** Kept for the page, so that the map of the next question is there at once. */
let here: Drawn | null = null;

/** The map, its code and the vectors of the example come only when someone opens the step. */
async function draw(): Promise<Drawn> {
  const { SearchMap, placeExample } = await import("./lab/SearchMap").catch(notArrived);
  return (here = { SearchMap, projection: await placeExample() });
}

/** The map that meaning search has in the Ask room, on the example of the home page. */
export function StepMap({ asked }: { asked: Answered }) {
  const [drawn, setDrawn] = React.useState(here);
  const [error, setError] = React.useState<Error | null>(null);
  const place = React.useRef<HTMLDivElement>(null);
  const wanted = !drawn && !error;
  React.useEffect(() => {
    if (!wanted) return;
    let left = false;
    draw().then((map) => { if (!left) setDrawn(map); }, (failure: Error) => { if (!left) setError(failure); });
    return () => { left = true; };
  }, [wanted]);
  const again = () => {
    place.current?.focus({ preventScroll: true }); // the button goes, and what comes next is here
    setError(null);
  };
  return (
    <StepPart title="On the map of the example’s passages" aside={<TermPill {...termOf("map")} />}>
      <div ref={place} tabIndex={-1} className="[container-type:inline-size] focus:outline-none">
        {drawn ? <drawn.SearchMap asked={asked} projection={drawn.projection} />
          : error ? <ErrorBox title="The map could not be drawn" error={error} onRetry={again} />
            : <LoadingMap words="Placing the passages on the map" className={FRAME} />}
      </div>
    </StepPart>
  );
}
