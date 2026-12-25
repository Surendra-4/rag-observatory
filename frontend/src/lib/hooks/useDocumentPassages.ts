"use client";

import * as React from "react";
import { studyApi } from "@/lib/api";
import type { DocumentPassage } from "@/lib/api/study";
import { asError } from "@/lib/utils/asError";

interface Read {
  docId: string | null;
  name: string | null;
  /** How many the file has; null until the server has said. */
  total: number | null;
  /** Those read so far, in order. */
  passages: DocumentPassage[];
  loading: boolean;
  error: Error | null;
}

export interface DocumentPassages extends Omit<Read, "docId"> {
  /** There are passages that have not been read yet. */
  more: boolean;
  /** Read the next page: for a button, and to try again after an error. */
  loadMore: () => void;
  /** For an empty element after the last passage: the next page is read as it comes near the screen. */
  endRef: (element: Element | null) => void;
}

/** How far below the screen the end of the list may be when the next page is asked for. */
const AHEAD = "600px 0px";

const unread = (docId: string | null): Read => ({ docId, name: null, total: null, passages: [], loading: docId !== null, error: null });

/** The passages of one file, whole and in order, a page at a time as the person scrolls. Null: no file. */
export function useDocumentPassages(docId: string | null): DocumentPassages {
  const [read, setRead] = React.useState<Read>(() => unread(docId));
  const [end, endRef] = React.useState<Element | null>(null);
  const request = React.useRef<AbortController | null>(null);
  // Never another file's passages, not even until the effect below has run.
  const { name, total, passages, loading, error } = read.docId === docId ? read : unread(docId);
  const offset = passages.length;
  const more = docId !== null && (total === null || offset < total);

  const readFrom = React.useCallback((offset: number) => {
    if (docId === null || request.current) return;
    const mine = (request.current = new AbortController());
    const settle = (next: (before: Read) => Read) => {
      if (mine.signal.aborted) return;
      request.current = null;
      setRead(next);
    };
    setRead((before) => ({ ...before, loading: true, error: null }));
    studyApi.getDocumentPassages(docId, { offset }, mine.signal).then(
      (page) => settle((before) => {
        const all = [...before.passages, ...page.passages];
        // An empty page is the end, whatever the count says, or it would be asked for again and again.
        return { docId, name: page.document_name, total: page.passages.length ? page.total : all.length, passages: all, loading: false, error: null };
      }),
      (e) => settle((before) => ({ ...before, loading: false, error: asError(e) })),
    );
  }, [docId]);

  React.useEffect(() => {
    setRead(unread(docId));
    readFrom(0);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [docId, readFrom]);

  const loadMore = React.useCallback(() => { if (more) readFrom(offset); }, [more, offset, readFrom]);

  // Watched anew after every page: an end that is still in sight then says so again. After an error only `loadMore` asks again.
  React.useEffect(() => {
    if (!end || !more || loading || error) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) loadMore(); }, { rootMargin: AHEAD });
    watch.observe(end);
    return () => watch.disconnect();
  }, [end, more, loading, error, loadMore]);

  return { name, total, passages, loading, error, more, loadMore, endRef };
}
