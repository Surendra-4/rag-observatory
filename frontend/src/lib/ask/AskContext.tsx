"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { documentsApi, searchApi, type ConversationTurn, type DocumentSummary, type RetrievalResult } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { useStreamingAsk } from "@/lib/hooks/useStreamingAsk";

export type Mode = "answer" | "passages";

/** How many passages to read for an answer, or to show for a plain search. */
export const COUNTS: Record<Mode, number[]> = { answer: [1, 2, 3, 5, 8], passages: [3, 5, 10, 20] };

/** A question typed on the public home page waits here until its asker has signed up. */
export const PENDING_QUESTION = "vf_pending_question";
const RECENT_KEEP = 6;
/**
 * How much of the conversation goes along with a follow-up. These mirror what the
 * server reads (HISTORY_* in src/api/schemas.py): it cuts anything longer itself,
 * so sending more would only make every follow-up after a long answer heavier.
 */
export const HISTORY_LIMITS = { turns: 4, questionChars: 2000, answerChars: 1500 } as const;

/** The first `n` characters, counted as the server counts them, so an emoji is not cut in half. */
function cut(text: string, n: number): string {
  return text.length <= n ? text : Array.from(text).slice(0, n).join("");
}

/** The earlier turns as the server will read them. */
function historyToSend(thread: ConversationTurn[]): ConversationTurn[] {
  return thread.slice(-HISTORY_LIMITS.turns).map((t) => ({
    question: cut(t.question, HISTORY_LIMITS.questionChars),
    answer: cut(t.answer, HISTORY_LIMITS.answerChars),
  }));
}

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
  /** Start over with a new question. */
  ask: (question?: string) => void;
  /** The questions already answered in this conversation, oldest first. */
  thread: ConversationTurn[];
  /** Ask something that builds on the answers so far. */
  followUp: (question: string) => void;
  clear: () => void;
  answer: ReturnType<typeof useStreamingAsk>;
  passages: { results: RetrievalResult[] | null; error: Error | null; busy: boolean };
  busy: boolean;
  library: DocumentSummary[] | null;
  refreshLibrary: () => void;
  recent: string[];
}

const AskContext = React.createContext<AskContextValue | null>(null);

/** One conversation at a time, shared by every search bar in the app. */
export function AskProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const userId = useAuth().user?.id ?? "anyone";
  const [draft, setDraft] = React.useState("");
  const [lookIn, setLookIn] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<Mode>("answer");
  const [counts, setCounts] = React.useState<Record<Mode, number>>({ answer: 3, passages: 5 });
  const [asked, setAsked] = React.useState<Asked | null>(null);
  const [thread, setThread] = React.useState<ConversationTurn[]>([]);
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
    setThread([]);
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

  const followUp = React.useCallback((text: string) => {
    const question = text.trim();
    if (!question || busy || !asked) return;
    // The answer goes along as far as the person saw it: a stopped one up to where
    // it stopped. An error message is not an answer and "Passages only" writes
    // none; the question alone still tells the server what the talk is about.
    const shown = asked.mode === "answer" && answer.state !== "error" ? answer.answer : "";
    const turns = [...thread, { question: asked.question, answer: shown }];
    setThread(turns);
    setAsked({ question, mode: "answer", lookIn: asked.lookIn });
    setDraft(question);
    void answer.start({
      query: question, k_docs: counts.answer, return_sources: true,
      document_ids: asked.lookIn ? [asked.lookIn] : undefined,
      history: historyToSend(turns),
    });
  }, [busy, asked, answer, thread, counts.answer]);

  const clear = React.useCallback(() => {
    answer.reset();
    setPassages({ results: null, error: null, busy: false });
    setAsked(null);
    setThread([]);
    setDraft("");
  }, [answer]);

  const value: AskContextValue = {
    draft, setDraft, lookIn, setLookIn, mode, setMode, counts, setCount: (m, n) => setCounts((c) => ({ ...c, [m]: n })), asked, ask, thread, followUp, clear, answer, passages, busy, library, refreshLibrary, recent,
  };
  return <AskContext.Provider value={value}>{children}</AskContext.Provider>;
}

export function useAsk(): AskContextValue {
  const ctx = React.useContext(AskContext);
  if (!ctx) throw new Error("useAsk must be used within <AskProvider>");
  return ctx;
}
