"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { documentsApi, searchApi, type DocumentSummary, type RetrievalResult } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { useStreamingAsk } from "@/lib/hooks/useStreamingAsk";

export type Mode = "answer" | "passages";

/** How many passages to read for an answer, or to show for a plain search. */
export const COUNTS: Record<Mode, number[]> = { answer: [1, 2, 3, 5, 8], passages: [3, 5, 10, 20] };

/** A question typed on the public home page waits here until its asker has signed up. */
export const PENDING_QUESTION = "vf_pending_question";
const RECENT_KEEP = 6;

interface Asked {
  question: string;
  mode: Mode;
  /** The file it was limited to, if any. */
  lookIn: string | null;
}

interface AskContextValue {
  draft: string;
  setDraft: (text: string) => void;
  lookIn: string | null;
  setLookIn: (docId: string | null) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  counts: Record<Mode, number>;
  setCount: (mode: Mode, n: number) => void;
  asked: Asked | null;
  ask: (question?: string) => void;
  clear: () => void;
  answer: ReturnType<typeof useStreamingAsk>;
  passages: { results: RetrievalResult[] | null; error: Error | null; busy: boolean };
  busy: boolean;
  library: DocumentSummary[] | null;
  refreshLibrary: () => void;
  recent: string[];
}

const AskContext = React.createContext<AskContextValue | null>(null);

/** One question at a time, shared by every search bar in the app. */
export function AskProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const userId = useAuth().user?.id ?? "anyone";
  const [draft, setDraft] = React.useState("");
  const [lookIn, setLookIn] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<Mode>("answer");
  const [counts, setCounts] = React.useState<Record<Mode, number>>({ answer: 3, passages: 5 });
  const [asked, setAsked] = React.useState<Asked | null>(null);
  const [library, setLibrary] = React.useState<DocumentSummary[] | null>(null);
  const [recent, setRecent] = React.useState<string[]>([]);
  const [passages, setPassages] = React.useState<AskContextValue["passages"]>({ results: null, error: null, busy: false });
  const answer = useStreamingAsk();
  const busy = answer.state === "streaming" || passages.busy;
  const recentKey = `vf_recent_${userId}`;

  const refreshLibrary = React.useCallback(() => {
    documentsApi.listDocuments().then((d) => setLibrary(d.documents)).catch(() => setLibrary((l) => l ?? []));
  }, []);

  React.useEffect(() => {
    refreshLibrary();
    try {
      setRecent(JSON.parse(window.localStorage.getItem(recentKey) ?? "[]"));
    } catch {
      setRecent([]);
    }
    if (new URLSearchParams(window.location.search).get("mode") === "passages") setMode("passages");
  }, [refreshLibrary, recentKey]);

  const ask = React.useCallback((text?: string) => {
    const question = (text ?? draft).trim();
    if (!question || busy) return;
    const documentIds = lookIn ? [lookIn] : undefined;
    setAsked({ question, mode, lookIn });
    setDraft(question);
    answer.reset();
    setPassages({ results: null, error: null, busy: false });
    if (mode === "answer") {
      void answer.start({ query: question, k_docs: counts.answer, return_sources: true, document_ids: documentIds });
    } else {
      setPassages({ results: null, error: null, busy: true });
      searchApi.searchDocuments({ query: question, k: counts.passages, document_ids: documentIds })
        .then((r) => setPassages({ results: r.results, error: null, busy: false }))
        .catch((e) => setPassages({ results: null, error: e instanceof Error ? e : new Error(String(e)), busy: false }));
    }
    setRecent((list) => {
      const next = [question, ...list.filter((q) => q !== question)].slice(0, RECENT_KEEP);
      try { window.localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
    router.push("/ask");
  }, [draft, busy, lookIn, mode, counts, answer, router, recentKey]);

  // Pick up a question someone typed on the home page before signing up.
  React.useEffect(() => {
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_QUESTION);
      window.sessionStorage.removeItem(PENDING_QUESTION);
    } catch { /* storage blocked */ }
    if (pending) setDraft(pending);
  }, []);

  const clear = React.useCallback(() => {
    answer.reset();
    setPassages({ results: null, error: null, busy: false });
    setAsked(null);
    setDraft("");
  }, [answer]);

  const value: AskContextValue = {
    draft, setDraft, lookIn, setLookIn, mode, setMode, counts, setCount: (m, n) => setCounts((c) => ({ ...c, [m]: n })), asked, ask, clear, answer, passages, busy, library, refreshLibrary, recent,
  };
  return <AskContext.Provider value={value}>{children}</AskContext.Provider>;
}

export function useAsk(): AskContextValue {
  const ctx = React.useContext(AskContext);
  if (!ctx) throw new Error("useAsk must be used within <AskProvider>");
  return ctx;
}
