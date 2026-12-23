"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { ApiError, documentsApi, searchApi, type ConversationTurn, type DocumentSummary, type RetrievalResult } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { useStreamingAsk, type CutShort } from "@/lib/hooks/useStreamingAsk";
import {
  BEAT_MS, FORGOTTEN_EVENT, answered, beingWritten, deleteAllConversations as deleteAllSaved, deleteConversation as deleteSaved, doneWriting,
  forgetConversations, isDeleted, keepOpenHere, markWriting, newId, newTurn, openHere, readConversations, saveTurn, wasForgotten,
  type Conversation, type SavedTurn,
} from "./conversations";
import { deleteFromAccount, useConversationSync, type SyncProblem } from "./sync";

export type Mode = "answer" | "passages";

/** How many passages to read for an answer, or to show for a plain search. */
export const COUNTS: Record<Mode, number[]> = { answer: [1, 2, 3, 5, 8], passages: [3, 5, 10, 20] };

/** A question typed on the public home page waits here until its asker has signed up. */
export const PENDING_QUESTION = "vf_pending_question";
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

/** A question already answered in this conversation. */
export type EarlierTurn = ConversationTurn & { cutShort?: CutShort };

interface Asked {
  question: string;
  mode: Mode;
  /** The file it was limited to, if any. */
  lookIn: string | null;
}

/** Why the last question on screen has no answer: the page that asked it went away, or another tab is still writing it. */
export type Unfinished = "interrupted" | "elsewhere";

/** A search that broke on the way, as opposed to one the server turned down. */
const brokeOff = (e: Error) => !(e instanceof ApiError) || e.code === "network_error";

const IDLE = { results: null, error: null, busy: false };

/** What a conversation's turns say, to tell whether another tab or device changed it. */
const turnsOf = (c: Conversation) => JSON.stringify(c.turns.map((t) => [t.id, t.state, t.answer, t.error]));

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
  thread: EarlierTurn[];
  /** Ask something that builds on the answers so far. */
  followUp: (question: string) => void;
  clear: () => void;
  answer: ReturnType<typeof useStreamingAsk>;
  passages: { results: RetrievalResult[] | null; error: Error | null; busy: boolean };
  busy: boolean;
  library: DocumentSummary[] | null;
  refreshLibrary: () => void;
  /** The conversation on screen, as it is saved. */
  conversation: Conversation | null;
  /** Its last question has no answer, and this page is not writing one. */
  unfinished: Unfinished | null;
  /** It was limited to a file that has since been deleted, so it cannot go on. */
  fileGone: boolean;
  askAgain: () => void;
  /** Kept with this account, newest first, as far as this browser knows. */
  conversations: Conversation[];
  /** Why that may not be all of them, or the latest. */
  syncProblem: SyncProblem | null;
  /** Ask the server for them again. Resolves when that is over, whether it worked or not. */
  syncConversations: () => Promise<void>;
  /** Show a saved conversation as it was left, ready to carry on. */
  openConversation: (id: string) => void;
  /** Deletes it on every device, and off the screen before it resolves. Rejects when the server did not do it. */
  deleteConversation: (id: string) => Promise<void>;
  deleteAllConversations: () => Promise<void>;
}

const AskContext = React.createContext<AskContextValue | null>(null);

/** One conversation at a time, shared by every search bar in the app. */
export function AskProvider({ children }: { children: React.ReactNode }) {
  const userId = useAuth().user?.id ?? null;
  // Everything starts afresh for another account, so nothing of one person's stays on screen for the next.
  return <AskState key={userId} userId={userId}>{children}</AskState>;
}

function AskState({ userId, children }: { userId: string | null; children: React.ReactNode }) {
  const router = useRouter();
  const [draft, setDraft] = React.useState("");
  const [lookIn, setLookIn] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<Mode>("answer");
  const [counts, setCounts] = React.useState<Record<Mode, number>>({ answer: 3, passages: 5 });
  const [conversation, setConversation] = React.useState<Conversation | null>(null);
  const [unfinished, setUnfinished] = React.useState<Unfinished | null>(null);
  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [library, setLibrary] = React.useState<DocumentSummary[] | null>(null);
  const [passages, setPassages] = React.useState<AskContextValue["passages"]>(IDLE);
  const answer = useStreamingAsk();
  const { reset: resetAnswer, restore: restoreAnswer } = answer;
  const busy = answer.state === "streaming" || passages.busy;
  /** The question this page is waiting on, and its conversation as it was then, until the answer is saved. */
  const waiting = React.useRef<{ base: Conversation; turn: SavedTurn } | null>(null);
  /** An answer cut off after the page began to be left, kept back until it is clear the page is staying. */
  const held = React.useRef<{ base: Conversation; turn: SavedTurn } | null>(null);
  /** The page began to be left. The person may still choose to stay. */
  const leaving = React.useRef(false);
  /** This account's conversations were forgotten (signed out): nothing more is kept or shown. */
  const forgotten = React.useRef(false);
  /** The conversation on screen, for what follows other tabs and devices. */
  const shown = React.useRef<Conversation | null>(null);
  React.useLayoutEffect(() => { shown.current = conversation; }, [conversation]);

  const asked = React.useMemo<Asked | null>(() => {
    const last = conversation?.turns.at(-1);
    return conversation && last ? { question: last.question, mode: last.mode, lookIn: conversation.lookIn?.id ?? null } : null;
  }, [conversation]);
  const thread = React.useMemo<EarlierTurn[]>(
    () => conversation?.turns.slice(0, -1).map(({ question, answer: shown, cutShort }) => ({ question, answer: shown, cutShort })) ?? [],
    [conversation],
  );
  const fileGone = !!conversation?.lookIn && !!library && !library.some((d) => d.doc_id === conversation.lookIn?.id);

  const refreshLibrary = React.useCallback(() => {
    documentsApi.listDocuments().then((d) => setLibrary(d.documents)).catch(() => setLibrary((l) => l ?? []));
  }, []);

  React.useEffect(() => {
    refreshLibrary();
    if (new URLSearchParams(window.location.search).get("mode") === "passages") setMode("passages");
  }, [refreshLibrary]);

  const unfinishedOf = React.useCallback((c: Conversation): Unfinished | null => {
    const last = c.turns[c.turns.length - 1];
    if (last.state !== "asking") return null;
    return userId && beingWritten(userId, last.id) ? "elsewhere" : "interrupted";
  }, [userId]);

  /** A saved conversation on screen as it stands. Nothing is asked. */
  const display = React.useCallback((c: Conversation) => {
    const last = c.turns[c.turns.length - 1];
    const left = unfinishedOf(c);
    const failed = last.state === "failed" ? last.error ?? "" : null;
    setConversation(c);
    setUnfinished(left);
    if (last.mode === "answer" && !left) {
      restoreAnswer({ answer: last.answer, sources: last.sources, searchQuery: last.searchQuery, errorMessage: failed, cutShort: last.cutShort ?? null });
    } else {
      resetAnswer();
    }
    const searched = last.mode === "passages" && !left;
    setPassages({ results: searched && failed === null ? last.sources : null, error: searched && failed !== null ? new Error(failed) : null, busy: false });
  }, [unfinishedOf, restoreAnswer, resetAnswer]);

  /** The open conversation, and the draft in the search bar, as they are after a reload. */
  const reopen = React.useCallback((c: Conversation) => {
    display(c);
    if (userId) keepOpenHere(userId, c.id);
    setDraft(c.turns[c.turns.length - 1].question);
  }, [display, userId]);

  /** Back to the start page. The conversation stays in the list. */
  const close = React.useCallback(() => {
    waiting.current = null;
    resetAnswer();
    setPassages(IDLE);
    setConversation(null);
    setUnfinished(null);
    if (userId) keepOpenHere(userId, null);
    setDraft("");
  }, [resetAnswer, userId]);

  /** Something else changed what is stored: the list follows, and so does the conversation on screen. */
  const follow = React.useCallback(() => {
    if (!userId || forgotten.current) return;
    const saved = readConversations(userId);
    setConversations(saved);
    const open = shown.current;
    if (!open || waiting.current || held.current) return; // this page's own answer comes first
    if (isDeleted(userId, open.id)) return close();
    const stored = saved.find((c) => c.id === open.id);
    if (stored && turnsOf(stored) !== turnsOf(open)) display(stored);
    else setUnfinished(unfinishedOf(open));
  }, [userId, close, display, unfinishedOf]);

  const { sync, problem: syncProblem } = useConversationSync(userId, forgotten, follow);

  /**
   * Keep this page's `turn` of `local` in this browser, and hand it in once it is
   * answered. Returns the conversation as it now stands, with what other tabs put in.
   * Null when it is not to be shown any more: deleted meanwhile (it is closed here
   * too), or forgotten.
   */
  const save = React.useCallback((local: Conversation, turn: SavedTurn): Conversation | null => {
    const mine = { ...local, turns: local.turns.some((t) => t.id === turn.id) ? local.turns.map((t) => (t.id === turn.id ? turn : t)) : [...local.turns, turn] };
    if (forgotten.current) return null;
    if (!userId) return mine;
    const kept = saveTurn(userId, mine, turn);
    if (kept.deleted) {
      close();
      return null;
    }
    setConversations(kept.list);
    if (turn.state !== "asking") void sync();
    return kept.conversation ?? mine;
  }, [userId, close, sync]);

  /** On screen after its answer is saved: another tab may have asked after it meanwhile. */
  const showSaved = React.useCallback((now: Conversation, turn: SavedTurn) => {
    if (now.turns[now.turns.length - 1].id === turn.id) setConversation(now);
    else display(now);
  }, [display]);

  /** The person is still here after all: keep the answer that was held back. */
  const stillHere = React.useCallback(() => {
    leaving.current = false;
    const h = held.current;
    held.current = null;
    const now = h && save(h.base, h.turn);
    if (h && now) showSaved(now, h.turn);
    return now;
  }, [save, showSaved]);

  /** Ask the last question of `next`; the turns before it are answered already. */
  const send = React.useCallback((next: Conversation) => {
    const turn = next.turns[next.turns.length - 1];
    const now = save(next, turn);
    if (!now) return; // deleted in another tab meanwhile: it stays deleted
    const earlier = now.turns.slice(0, now.turns.findIndex((t) => t.id === turn.id));
    const documentIds = now.lookIn ? [now.lookIn.id] : undefined;
    setConversation(now);
    if (userId) keepOpenHere(userId, now.id);
    waiting.current = { base: now, turn };
    setUnfinished(null);
    setDraft(turn.question);
    if (turn.mode === "answer") {
      setPassages(IDLE);
      void answer.start({
        query: turn.question, k_docs: counts.answer, return_sources: true, document_ids: documentIds,
        history: earlier.length ? historyToSend(earlier) : undefined,
      });
    } else {
      resetAnswer();
      setPassages({ results: null, error: null, busy: true });
      searchApi.searchDocuments({ query: turn.question, k: counts.passages, document_ids: documentIds })
        .then((r) => setPassages({ results: r.results, error: null, busy: false }))
        .catch((e) => setPassages({ results: null, error: e instanceof Error ? e : new Error(String(e)), busy: false }));
    }
  }, [save, userId, answer, counts, resetAnswer]);

  // Save the answer the moment it is in (written, stopped part-way, or failed). A
  // layout effect, so it is saved before the page can take the next question.
  React.useLayoutEffect(() => {
    const w = waiting.current;
    if (!w) return;
    let result: Parameters<typeof answered>[1];
    let broke: boolean;
    if (w.turn.mode === "passages") {
      if (passages.busy) return;
      result = { answer: "", sources: passages.results ?? [], searchQuery: null, error: passages.error?.message };
      broke = !!passages.error && brokeOff(passages.error);
    } else if (answer.state === "done" || answer.state === "error") {
      result = {
        answer: answer.answer, sources: answer.sources, searchQuery: answer.searchQuery,
        error: answer.state === "error" ? answer.errorMessage ?? "" : undefined,
        cutShort: answer.state === "done" && answer.answer ? answer.cutShort ?? undefined : undefined,
      };
      broke = answer.cutOff;
    } else {
      return;
    }
    waiting.current = null;
    const turn = answered(w.turn, result);
    // Leaving the page breaks the connection before the page is gone, and the
    // person may still choose to stay. Only if they do is it a failed answer;
    // if the page goes, the question stays unanswered and comes back as interrupted.
    if (broke && leaving.current) {
      held.current = { base: w.base, turn };
      return;
    }
    const now = save(w.base, turn);
    if (now) showSaved(now, turn);
  }, [passages, answer.state, answer.answer, answer.sources, answer.searchQuery, answer.errorMessage, answer.cutShort, answer.cutOff, save, showSaved]);

  // Other pages see that this one is still writing (see beingWritten).
  React.useEffect(() => {
    const turn = waiting.current?.turn;
    if (!busy || !userId || !turn) return;
    const beat = () => { if (!forgotten.current) markWriting(userId, turn.id); };
    beat();
    const timer = window.setInterval(beat, BEAT_MS);
    return () => {
      window.clearInterval(timer);
      doneWriting(userId, turn.id);
    };
  }, [busy, userId]);

  // The conversation this tab had open comes back on a reload, before the page is drawn.
  React.useLayoutEffect(() => {
    if (!userId) return;
    const saved = readConversations(userId);
    setConversations(saved);
    const open = saved.find((c) => c.id === openHere(userId));
    if (open) reopen(open);
  }, [userId, reopen]);

  /** Signed out here or in another tab: drop everything of this account, and keep nothing more. */
  const drop = React.useCallback(() => {
    if (!userId || forgotten.current) return;
    forgotten.current = true;
    held.current = null;
    forgetConversations(userId); // again, in case this tab wrote something back just before it heard
    close();
    setConversations([]);
  }, [userId, close]);

  React.useEffect(() => {
    if (!userId) return;
    const onStorage = (e: StorageEvent) => (wasForgotten(userId, e) ? drop() : follow());
    const onForget = (e: Event) => { if ((e as CustomEvent<string>).detail === userId) drop(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener(FORGOTTEN_EVENT, onForget);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(FORGOTTEN_EVENT, onForget);
    };
  }, [userId, follow, drop]);

  // While another tab writes the answer, look again now and then: it may finish, or go away.
  React.useEffect(() => {
    if (unfinished !== "elsewhere") return;
    const timer = window.setInterval(follow, BEAT_MS);
    return () => window.clearInterval(timer);
  }, [unfinished, follow]);

  // "beforeunload" comes first, and Chrome cuts the answer off right after it, but
  // the person may still stay (another part of the app may ask them to). Only
  // "pagehide" means the page is going; "pageshow" brings it back from the cache.
  React.useEffect(() => {
    const leave = () => { leaving.current = true; };
    const go = () => {
      leaving.current = true;
      const turn = waiting.current?.turn ?? held.current?.turn;
      if (turn && userId) doneWriting(userId, turn.id); // nothing is writing it any more
    };
    window.addEventListener("beforeunload", leave);
    window.addEventListener("pagehide", go);
    window.addEventListener("pageshow", stillHere);
    return () => {
      window.removeEventListener("beforeunload", leave);
      window.removeEventListener("pagehide", go);
      window.removeEventListener("pageshow", stillHere);
    };
  }, [userId, stillHere]);

  const ask = React.useCallback((text?: string) => {
    const question = (text ?? draft).trim();
    if (!question || busy) return;
    stillHere();
    const file = lookIn ? { id: lookIn, name: library?.find((d) => d.doc_id === lookIn)?.document_name ?? null } : null;
    send({ id: newId(), at: Date.now(), lookIn: file, turns: [newTurn(question, mode)] });
    router.push("/ask");
  }, [draft, busy, stillHere, lookIn, library, mode, send, router]);

  // Pick up a question someone typed on the home page before signing up.
  React.useEffect(() => {
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_QUESTION);
      window.sessionStorage.removeItem(PENDING_QUESTION);
    } catch { /* storage blocked */ }
    if (pending) setDraft(pending);
  }, []);

  // A follow-up is always written as an answer, whatever the question before it was.
  const followUp = React.useCallback((text: string) => {
    const question = text.trim();
    if (!question || busy || !conversation || fileGone) return;
    const kept = held.current;
    const now = stillHere();
    const base = kept ? now : conversation;
    if (base) send({ ...base, turns: [...base.turns, newTurn(question, "answer")] });
  }, [busy, conversation, fileGone, stillHere, send]);

  // The same question again, in the same place in the conversation.
  const askAgain = React.useCallback(() => {
    if (!conversation || busy || fileGone) return;
    stillHere();
    const left = unfinishedOf(conversation);
    setUnfinished(left);
    if (left === "interrupted") send(conversation);
  }, [conversation, busy, fileGone, stillHere, unfinishedOf, send]);

  const clear = React.useCallback(() => {
    stillHere();
    close();
  }, [stillHere, close]);

  const openConversation = React.useCallback((id: string) => {
    if (busy) return;
    stillHere();
    const saved = userId && !forgotten.current ? readConversations(userId).find((c) => c.id === id) : undefined;
    if (saved) reopen(saved);
  }, [busy, stillHere, userId, reopen]);

  const deleteConversation = React.useCallback(async (id: string) => {
    if (!userId || forgotten.current) return;
    await deleteFromAccount(userId, id);
    if (forgotten.current) return;
    deleteSaved(userId, id);
    flushSync(follow);
  }, [userId, follow]);

  const deleteAllConversations = React.useCallback(async () => {
    if (!userId || forgotten.current) return;
    await deleteFromAccount(userId);
    if (forgotten.current) return;
    deleteAllSaved(userId);
    flushSync(follow);
    void sync(); // one that was being handed in just then is still there: it goes too
  }, [userId, follow, sync]);

  const value: AskContextValue = {
    draft, setDraft, lookIn, setLookIn, mode, setMode, counts, setCount: (m, n) => setCounts((c) => ({ ...c, [m]: n })), asked, ask, thread, followUp, clear, answer, passages, busy, library, refreshLibrary,
    conversation, unfinished, fileGone, askAgain, conversations, syncProblem, syncConversations: sync, openConversation, deleteConversation, deleteAllConversations,
  };
  return <AskContext.Provider value={value}>{children}</AskContext.Provider>;
}

export function useAsk(): AskContextValue {
  const ctx = React.useContext(AskContext);
  if (!ctx) throw new Error("useAsk must be used within <AskProvider>");
  return ctx;
}
