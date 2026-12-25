"use client";

import * as React from "react";
import { studyApi } from "@/lib/api";
import type { DocumentInNumbers, DocumentPassage } from "@/lib/api/study";
import type { DocumentPassages } from "@/lib/hooks/useDocumentPassages";

/** As many as the server sends at once. Someone can ask for passages only so often in a day, so a long file is not to take fifty requests. */
const AT_ONCE = 200;
/** Of more than this a strip as wide as the page would show nothing but lines. */
export const MOST_DRAWN = 1000;

export interface PassagesToDraw {
  /** From the first one on, without a gap: all of the file, or as many as are drawn. */
  passages: readonly DocumentPassage[];
  /** No more will come. */
  over: boolean;
  /** Why the rest did not come. */
  error: Error | null;
}

/** The passages of a file as the strip of it needs them: the first page is the one that the list has `read`, and the rest comes in few pieces. */
export function usePassagesToDraw(doc: DocumentInNumbers, read: DocumentPassages): PassagesToDraw {
  const [rest, setRest] = React.useState<{ from: number; passages: DocumentPassage[] }>({ from: 0, passages: [] });
  const [end, setEnd] = React.useState<{ error: Error | null } | null>(null);
  const { doc_id, passages: count } = doc;
  const here = read.passages.length;
  const first = React.useRef(0);
  const begun = here > 0;
  if (begun && first.current === 0) first.current = here;

  React.useEffect(() => {
    if (!begun) return;
    const from = first.current;
    const stop = new AbortController();
    const all: DocumentPassage[] = [];
    const readOn = async () => {
      while (from + all.length < Math.min(count, MOST_DRAWN)) {
        const { passages } = await studyApi.getDocumentPassages(doc_id, { offset: from + all.length, limit: AT_ONCE }, stop.signal);
        if (stop.signal.aborted || !passages.length) return;
        all.push(...passages);
        setRest({ from, passages: [...all] });
      }
    };
    readOn().then(() => null, (error: Error) => error).then((error) => { if (!stop.signal.aborted) setEnd({ error }); });
    return () => stop.abort();
  }, [begun, count, doc_id]);

  const passages = React.useMemo(
    () => (here >= rest.from + rest.passages.length ? read.passages : [...read.passages.slice(0, rest.from), ...rest.passages]),
    [here, read.passages, rest],
  );
  return { passages, over: end !== null, error: end?.error ?? null };
}
