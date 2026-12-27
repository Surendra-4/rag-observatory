"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { notePasted } from "@/components/files/kinds";
import { ApiError, documentsApi, searchApi, type AskRequest, type ConversationTurn, type DocumentSummary, type RetrievalResult } from "@/lib/api";
import type { SavedPipeline } from "@/lib/api/pipelines";
import type { SearchSteps } from "@/lib/api/steps";
import { useAuth } from "@/lib/auth/AuthContext";
import { useStreamingAsk, type CutShort } from "@/lib/hooks/useStreamingAsk";
import { asError } from "@/lib/utils/asError";
import {
  BEAT_MS, FORGOTTEN_EVENT, answered, beingWritten, deleteAllConversations as deleteAllSaved, deleteConversation as deleteSaved, doneWriting,
  forgetConversations, isDeleted, keepLookInHere, keepOpenHere, lookInHere, markWriting, newId, newTurn, openHere, readConversations, saveTurn, wasForgotten,
  type Conversation, type SavedTurn,
} from "./conversations";
import { bringIn, changePending, forgetPending, pendingQuestion } from "./pendingQuestion";
import { isNoSuchPipeline, useOwnPipelines, type AskedThrough, type OwnPipelines } from "./pipelines";
import { QUESTION_CHARS } from "./question";
import { deleteFromAccount, useConversationSync, type SyncProblem } from "./sync";

export type Mode = "answer" | "passages";

/** How many passages to read for an answer, or to show for a plain search. */
export const COUNTS: Record<Mode, number[]> = { answer: [1, 2, 3, 5, 8], passages: [3, 5, 10, 20] };
const FIRST_COUNTS: Record<Mode, number> = { answer: 3, passages: 5 };

/**
 * How much of the conversation goes along with a follow-up. These mirror what the
 * server reads (HISTORY_* in src/api/schemas.py): it cuts anything longer itself,
 * so sending more would only make every follow-up after a long answer heavier.
 */
export const HISTORY_LIMITS = { turns: 4, questionChars: QUESTION_CHARS, answerChars: 1500 } as const;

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
export type EarlierTurn = ConversationTurn & { mode: Mode; cutShort?: CutShort; pipeline?: AskedThrough };

/** `c` with its last question noted as asked through `pipeline`, or as the site does it. */
function askedThrough(c: Conversation, pipeline: SavedPipeline | null): Conversation {
  const { pipeline: before, ...turn } = c.turns[c.turns.length - 1];
  if (!before && !pipeline) return c;
  return { ...c, turns: [...c.turns.slice(0, -1), pipeline ? { ...turn, pipeline: { id: pipeline.id, name: pipeline.name } } : turn] };
}

interface Asked {
  question: string;
  mode: Mode;
  /** The file it was limited to, if any. */
  lookIn: string | null;
}

/** Why the last question on screen has no answer: the page that asked it went away, or another tab is still writing it. */
type Unfinished = "interrupted" | "elsewhere";

/** A search that broke on the way, as opposed to one the server turned down. */
const brokeOff = (e: Error) => !(e instanceof ApiError) || e.code === "network_error";

const IDLE = { results: null, steps: null, error: null, busy: false };

/** What a conversation's turns say, to tell whether another tab or device changed it. */
const turnsOf = (c: Conversation) => JSON.stringify(c.turns.map((t) => [t.id, t.state, t.answer, t.error]));

interface AskContextValue {
  draft: string;
  setDraft: (text: string) => void;
  /** The file the next new question looks in; null for all of them. A follow-up looks where its conversation does. */
  lookIn: string | null;
  /** The file chosen for new questions, by its name too, which is there before the list of files is. */
  chosen: Conversation["lookIn"];
  /** Where new questions look from now on, chosen as such. A reload of this tab keeps it. */
  chooseLookIn: (docId: string | null) => void;
  /** "Ask about" a file: the next new question looks in it, and only that one. Null takes it back. */
  setLookIn: (docId: string | null) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  counts: Record<Mode, number>;
  /** Those that the person chose. A pipeline says itself how many it sends, and only such a choice goes before that. */
  picked: Partial<Record<Mode, number>>;
  /** Null takes the choice back. */
  setCount: (mode: Mode, n: number | null) => void;
  /** This account's own, and which one the next question goes through. */
  pipelines: OwnPipelines;
  asked: Asked | null;
  /** Start over with a new question. */
  ask: (question?: string) => void;
  /** The questions already answered in this conversation, oldest first. */
  thread: EarlierTurn[];
  /** Ask something that builds on the answers so far. */
  followUp: (question: string) => void;
  clear: () => void;
  answer: ReturnType<typeof useStreamingAsk>;
  /** `steps`: how the search was done; null for one kept from before. */
  passages: { results: RetrievalResult[] | null; steps: SearchSteps | null; error: Error | null; busy: boolean };
  busy: boolean;
  /** The files this person can search, as the server last listed them. Null until it has: that says nothing of whether there are any. */
  library: DocumentSummary[] | null;
  /** Why the list could not be read the last time. Null once it could, and while it is being read again. */
  libraryError: Error | null;
  /** Read it again. Resolves once that is over, with whether it worked. */
  refreshLibrary: () => Promise<boolean>;
  /** The conversation on screen, as it is saved. */
  conversation: Conversation | null;
  /** This browser refused to store it, and the account could not be given it either: it lasts as long as the page does. */
  onlyHere: boolean;
  /** Its last question has no answer, and this page is not writing one. */
  unfinished: Unfinished | null;
  /** It was limited to a file that has since been deleted, so it cannot go on. */
  fileGone: boolean;
  /**
   * Ask a question of this conversation once more, as it was asked. The one at place `turn` (from 0) comes after the
   * others, and its answer from before stays. Without a place: the last one, which was left without an answer.
   */
  askAgain: (turn?: number) => void;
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

type Listed = Pick<AskContextValue, "library" | "libraryError">;

const AskContext = React.createContext<AskContextValue | null>(null);

/** One conversation at a time, shared by every search bar in the app. */
export function AskProvider({ children }: { children: React.ReactNode }) {
  const userId = useAuth().user?.id ?? null;
  // Everything starts afresh once an account has left, so nothing of one person's stays on screen for the next. Where nobody was
  // signed in there is nothing to drop, and the page that somebody signs in on stays as it is.
  const [now, setNow] = React.useState({ userId, left: 0 });
  if (now.userId !== userId) setNow({ userId, left: now.userId === null ? now.left : now.left + 1 });
  return <AskState key={now.left} userId={userId}>{children}</AskState>;
}

function AskState({ userId, children }: { userId: string | null; children: React.ReactNode }) {
  const router = useRouter();
  const [draft, setDraft] = React.useState("");
  const [chosen, setChosen] = React.useState<Conversation["lookIn"]>(null);
  const [about, setAbout] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<Mode>("answer");
  const [picked, setPicked] = React.useState<AskContextValue["picked"]>({});
  const counts = React.useMemo(() => ({ ...FIRST_COUNTS, ...picked }), [picked]);
  const pipelines = useOwnPipelines(userId);
  const [conversation, setConversation] = React.useState<Conversation | null>(null);
  const [unfinished, setUnfinished] = React.useState<Unfinished | null>(null);
  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [{ library, libraryError }, setListed] = React.useState<Listed>({ library: null, libraryError: null });
  /** How often the list of files was asked for: only what the last request brings counts. */
  const listings = React.useRef(0);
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
    () => conversation?.turns.slice(0, -1).map((t) => ({ question: t.question, mode: t.mode, answer: t.answer, cutShort: t.cutShort, pipeline: t.pipeline })) ?? [],
    [conversation],
  );
  const isGone = (docId: string) => !!library && !library.some((d) => d.doc_id === docId);
  const fileGone = !!conversation?.lookIn && isGone(conversation.lookIn.id);
  // One deleted since it was chosen is not looked in any more.
  const lookIn = [about, chosen?.id ?? null].find((id) => id !== null && !isGone(id)) ?? null;
  /** A file with its name. Before the list of files is there, the conversation on screen and the choice know what theirs is called. */
  const named = React.useCallback((docId: string): NonNullable<Conversation["lookIn"]> => ({
    id: docId,
    name: library?.find((d) => d.doc_id === docId)?.document_name ?? [conversation?.lookIn, chosen].find((file) => file?.id === docId)?.name ?? null,
  }), [library, conversation, chosen]);

  const refreshLibrary = React.useCallback(async () => {
    const listing = ++listings.current;
    const say = (news: Partial<Listed>) => { if (listing === listings.current) setListed((was) => ({ ...was, ...news })); };
    setListed((was) => (was.libraryError ? { ...was, libraryError: null } : was));
    try {
      const { documents } = await documentsApi.listDocuments();
      notePasted(documents);
      say({ library: documents });
      return true;
    } catch (e) {
      // The list stays as it was: a failure is no news of any file.
      say({ libraryError: asError(e) });
      return false;
    }
  }, []);

  React.useEffect(() => { if (userId) void refreshLibrary(); }, [userId, refreshLibrary]);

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
    setPassages({ results: searched && failed === null ? last.sources : null, steps: null, error: searched && failed !== null ? new Error(failed) : null, busy: false });
  }, [unfinishedOf, restoreAnswer, resetAnswer]);

  /** The search bar and its switch as `turn` was asked: its words, and what it asked for. Where it looked is its conversation's own. */
  const setBar = React.useCallback((turn: SavedTurn) => {
    setDraft(turn.question);
    setMode(turn.mode);
  }, []);

  /** The open conversation, with the search bar as its last question was asked, as they are after a reload. */
  const reopen = React.useCallback((c: Conversation) => {
    display(c);
    if (userId) keepOpenHere(userId, c.id);
    setBar(c.turns[c.turns.length - 1]);
  }, [display, userId, setBar]);

  /** Back to the start page, with the question they brought along if it still waits. The conversation stays in the list. */
  const close = React.useCallback(() => {
    waiting.current = null;
    resetAnswer();
    setPassages(IDLE);
    setConversation(null);
    setUnfinished(null);
    if (userId) keepOpenHere(userId, null);
    setDraft((userId && pendingQuestion(userId)) ?? "");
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

  const { sync, problem: syncProblem, atRisk } = useConversationSync(userId, forgotten, follow);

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
    return kept.conversation;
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

  /** Ask the last question of `c` in the light of the turns before it, or, when it repeats one, of those before that. */
  const send = React.useCallback((c: Conversation) => {
    pipelines.heard();
    const through = pipelines.next();
    const next = askedThrough(c, through instanceof Promise ? null : through);
    const turn = next.turns[next.turns.length - 1];
    const now = save(next, turn);
    if (!now) return; // deleted in another tab meanwhile: it stays deleted
    // Where the one it repeats was let go to make room, so was all that came before it.
    const at = now.turns.findIndex((t) => t.id === (turn.again ?? turn.id));
    const earlier = now.turns.slice(0, Math.max(at, 0));
    const documentIds = now.lookIn ? [now.lookIn.id] : undefined;
    setConversation(now);
    if (userId) keepOpenHere(userId, now.id);
    waiting.current = { base: now, turn };
    setUnfinished(null);
    setBar(turn);
    /** It goes another way than was noted: which pipeline is in use was only now known, or that one is gone. */
    const goes = (pipeline: SavedPipeline | null) => {
      if (waiting.current?.turn.id !== turn.id) return;
      const base = askedThrough(waiting.current.base, pipeline);
      waiting.current = { base, turn: base.turns[base.turns.length - 1] };
      setConversation(base);
    };
    /** Whether it was refused only because its pipeline has been deleted. Then it is asked as the site does it. */
    const fallsBack = (refusal: unknown): boolean => {
      const used = waiting.current?.turn.id === turn.id && waiting.current.turn.pipeline;
      if (!used || !isNoSuchPipeline(refusal)) return false;
      pipelines.gone(used.id);
      goes(null);
      return true;
    };
    const known = through instanceof Promise ? through.then((pipeline) => { goes(pipeline); return pipeline; }) : through;
    if (turn.mode === "answer") {
      setPassages(IDLE);
      const plain: AskRequest = {
        query: turn.question, k_docs: counts.answer, return_sources: true, document_ids: documentIds,
        history: earlier.length ? historyToSend(earlier) : undefined,
      };
      const request = (pipeline: SavedPipeline | null): AskRequest => (pipeline ? { ...plain, k_docs: picked.answer, pipeline: pipeline.id } : plain);
      void answer.start(known instanceof Promise ? known.then(request) : request(known), (refusal) => (fallsBack(refusal) ? plain : null));
    } else {
      resetAnswer();
      setPassages({ ...IDLE, busy: true });
      const search = (pipeline: SavedPipeline | null) => searchApi.searchDocuments({
        query: turn.question, k: pipeline ? picked.passages : counts.passages, document_ids: documentIds, return_steps: true, ...(pipeline && { pipeline: pipeline.id }),
      });
      (known instanceof Promise ? known.then(search) : search(known))
        .catch((e) => { if (fallsBack(e)) return search(null); throw e; })
        .then((r) => setPassages({ ...IDLE, results: r.results, steps: r.steps ?? null }))
        .catch((e) => setPassages({ ...IDLE, error: asError(e) }));
    }
  }, [save, userId, setBar, answer, counts, picked, pipelines, resetAnswer]);

  // The last answer knows best what is left today.
  const { tell } = pipelines;
  React.useEffect(() => { if (answer.spent) tell(answer.spent.left_today); }, [answer.spent, tell]);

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

  // The conversation this tab had open comes back on a reload, before the page is drawn. Whoever has just come in with a
  // question from the home page finds that one instead, and again after each reload until it is asked or emptied.
  React.useLayoutEffect(() => {
    if (!userId) return;
    const saved = readConversations(userId);
    setConversations(saved);
    setChosen(lookInHere(userId));
    if (bringIn(userId)) keepOpenHere(userId, null);
    const open = saved.find((c) => c.id === openHere(userId));
    const waits = pendingQuestion(userId);
    if (open) reopen(open);
    else if (waits) setDraft(waits);
  }, [userId, reopen]);

  /** What the person types. While it is the question they brought along, that is kept as they change it. */
  const type = React.useCallback((text: string) => {
    if (userId && pendingQuestion(userId) === draft) changePending(userId, text);
    setDraft(text);
  }, [userId, draft]);

  const choose = React.useCallback((file: Conversation["lookIn"]) => {
    setChosen(file);
    if (userId && !forgotten.current) keepLookInHere(userId, file);
  }, [userId]);
  const chooseLookIn = React.useCallback((docId: string | null) => {
    choose(docId === null ? null : named(docId));
    setAbout(null);
  }, [choose, named]);
  // Nothing is kept of a file that was deleted.
  const chosenIsGone = !!chosen && isGone(chosen.id);
  React.useEffect(() => { if (chosenIsGone) choose(null); }, [chosenIsGone, choose]);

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
    if (userId && pendingQuestion(userId)?.trim() === question) forgetPending(); // it is in its conversation now
    setAbout(null);
    send({ id: newId(), at: Date.now(), lookIn: lookIn ? named(lookIn) : null, turns: [newTurn(question, mode)] });
    router.push("/ask");
  }, [draft, busy, stillHere, lookIn, named, userId, mode, send, router]);

  /** One more question in the conversation on screen, or one of its own once more: `again` is the turn it was in then. */
  const goOn = React.useCallback((question: string, as: Mode, again?: string) => {
    if (busy || !conversation || fileGone) return;
    const kept = held.current;
    const now = stillHere();
    const base = kept ? now : conversation;
    if (base) send({ ...base, turns: [...base.turns, newTurn(question, as, again)] });
  }, [busy, conversation, fileGone, stillHere, send]);

  // A follow-up is always written as an answer, whatever the question before it was.
  const followUp = React.useCallback((text: string) => {
    const question = text.trim();
    if (question) goOn(question, "answer");
  }, [goOn]);

  const askAgain = React.useCallback((turn?: number) => {
    if (!conversation || busy || fileGone) return;
    if (turn !== undefined) {
      // An answered turn is never written over, neither here nor on the server: asked again, it is a turn of its own.
      const { question, mode, id, again } = conversation.turns[turn];
      return goOn(question, mode, again ?? id);
    }
    stillHere();
    const left = unfinishedOf(conversation);
    setUnfinished(left);
    if (left === "interrupted") send(conversation);
  }, [conversation, busy, fileGone, goOn, stillHere, unfinishedOf, send]);

  const clear = React.useCallback(() => {
    stillHere();
    if (!conversation) {
      // At the start already, so it is the start that is cleared.
      forgetPending();
      setAbout(null);
    }
    close();
  }, [stillHere, conversation, close]);

  const setLookIn = React.useCallback((docId: string | null) => {
    setAbout(docId);
    // A follow-up would look where the conversation on screen does. An answer on its way is not given up for it.
    if (docId === null || !conversation || busy) return;
    stillHere();
    close();
  }, [conversation, busy, stillHere, close]);

  const openConversation = React.useCallback((id: string) => {
    if (busy) return;
    stillHere();
    setAbout(null);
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
    draft, setDraft: type, lookIn, chosen, chooseLookIn, setLookIn, mode, setMode, counts, picked, setCount: (m, n) => setPicked(({ [m]: _, ...others }) => (n === null ? others : { ...others, [m]: n })), pipelines, asked, ask, thread, followUp, clear, answer, passages, busy, library, libraryError, refreshLibrary,
    conversation, onlyHere: !!conversation && atRisk.includes(conversation.id), unfinished, fileGone, askAgain, conversations, syncProblem, syncConversations: sync, openConversation, deleteConversation, deleteAllConversations,
  };
  return <AskContext.Provider value={value}>{children}</AskContext.Provider>;
}

export function useAsk(): AskContextValue {
  const ctx = React.useContext(AskContext);
  if (!ctx) throw new Error("useAsk must be used within <AskProvider>");
  return ctx;
}
