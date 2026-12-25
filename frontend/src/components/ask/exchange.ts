import type { RetrievalResult } from "@/lib/api";
import type { Mode } from "@/lib/ask/AskContext";
import { citedPassages, withoutCitations } from "@/lib/utils/citations";
import { referenceFor } from "@/lib/utils/evidence";

/** A question on screen with what came of it, as far as its sources go. */
export interface Exchange {
  question: string;
  mode: Mode;
  /** Empty when none was written, or it failed partway: what is not shown must not choose what gets marked either. */
  written: string;
  sources: RetrievalResult[];
  /** The answer is still on its way. */
  busy?: boolean;
}

/** The passages an answer cites, in the order of their numbers. */
export const citedIn = ({ written, sources }: Exchange): number[] => citedPassages(written, sources.length).sort((a, b) => a - b);

/** An answer rests on what it cites and on nothing else. One that cites nothing may rest on any of them. */
function restsOn(exchange: Exchange): RetrievalResult[] {
  const cited = citedIn(exchange);
  return cited.length && !exchange.busy ? cited.map((n) => exchange.sources[n - 1]) : exchange.sources;
}

/** Where in its file a passage is: "page 12, passage 57". */
export const placeOf = ({ page_number, chunk_index }: RetrievalResult): string =>
  [page_number != null && `page ${page_number}`, chunk_index != null && `passage ${chunk_index + 1}`].filter(Boolean).join(", ");

/** The files that hold what it rests on. */
export const filesOf = (exchange: Exchange) => new Set(restsOn(exchange).map((source) => source.doc_id));

/** What the panel says of the sources, and the words to look for in them. */
export function evidenceOf(exchange: Exchange) {
  const { question, mode, written, busy } = exchange;
  const cited = citedIn(exchange);
  return {
    cited,
    reference: mode === "passages" ? question : referenceFor(question, withoutCitations(written), restsOn(exchange)),
    about: PASSAGES[cited.length || (busy && mode === "answer") ? "cited" : written ? "uncited" : "searched"],
  };
}

/** What the passages of an answer are, and what a mark in one of them means. */
const PASSAGES = {
  cited: {
    title: "Where it says so",
    about: "The answer cites these. A marked sentence is the closest in wording to the question and the answer.",
  },
  /** Older conversations, and models that do not cite. */
  uncited: {
    title: "Closest passages",
    about: "This answer does not say which passages it rests on. A marked sentence is the closest in wording to the question and the answer.",
  },
  /** No answer to go by: a search for passages, or an answer that failed or was stopped before its first word. */
  searched: {
    title: "Passages",
    about: "A marked sentence is the closest in wording to your question.",
  },
} as const;
