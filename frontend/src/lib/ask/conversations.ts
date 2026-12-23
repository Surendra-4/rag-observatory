import type { RetrievalResult } from "@/lib/api";
import type { CutShort } from "@/lib/hooks/useStreamingAsk";
import type { Mode } from "./AskContext";

/*
 * Conversations are kept in this browser only, one list per account. The server
 * keeps no record of what people asked, so this is what brings a conversation back
 * after a reload, or tomorrow. Nothing here throws: a browser that will not store
 * anything simply forgets, and the page goes on as before.
 *
 * Several tabs may have the same conversation open. The rule: a tab only ever puts
 * in its own turn, by its id, into what is stored at that moment, so a turn asked in
 * another tab is never written over, and two questions asked at the same time are
 * both kept, in the order they were asked. A deleted conversation is remembered as
 * deleted and is never written back. One dropped only to make room can come back
 * when it is asked in again.
 */

export interface SavedTurn {
  id: string;
  question: string;
  mode: Mode;
  /**
   * The answer as far as the person saw it: cut short where it was stopped, and
   * empty when none was written (failed, stopped at once, or "Passages only").
   */
  answer: string;
  /** What "Where it says so" and the citations are drawn from. */
  sources: RetrievalResult[];
  /** What the server searched for: a follow-up is restated on its own. */
  searchQuery: string | null;
  /** "asking" until the answer is in. A page closed before then leaves it so. */
  state: "asking" | "done" | "failed";
  /** What went wrong, for a failed turn. */
  error?: string;
  /** Why the answer is not whole, when it stops early. */
  cutShort?: CutShort;
}

export interface Conversation {
  id: string;
  /** When it was last asked in, in milliseconds. */
  at: number;
  /** The file it was limited to, by name too, for when the file is gone. */
  lookIn: { id: string; name: string | null } | null;
  turns: SavedTurn[];
}

/** How much is kept: whole conversations, characters of stored text in one, and ids of deleted ones. */
export const KEEP = { conversations: 30, chars: 100_000, deleted: 100 } as const;
/** A tab writing an answer says so this often; a mark older than ALIVE_MS is from a tab that has gone. */
export const BEAT_MS = 3_000;
const ALIVE_MS = 10_000;
/** Told within this tab when an account's conversations are forgotten (other tabs hear the storage event). */
export const FORGOTTEN_EVENT = "vf:conversations-forgotten";
const VERSION = 1;

interface Store {
  conversations: Conversation[];
  /** Deleted conversations, newest first, so that no tab writes one back. */
  deleted: string[];
}

const listKey = (userId: string) => `vf_conversations_${userId}`;
const writingKey = (userId: string) => `vf_writing_${userId}`;
const openKey = (userId: string) => `vf_open_conversation_${userId}`;

/** For conversations and turns: unique within one browser, which is all they need. */
export function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A question that waits for its answer. */
export function newTurn(question: string, mode: Mode): SavedTurn {
  return { id: newId(), question, mode, answer: "", sources: [], searchQuery: null, state: "asking" };
}

/** `turn` answered as it was shown; an error is not an answer. */
export function answered(turn: SavedTurn, result: Pick<SavedTurn, "answer" | "sources" | "searchQuery" | "error" | "cutShort">): SavedTurn {
  const failed = result.error !== undefined;
  return { ...turn, ...result, answer: failed ? "" : result.answer, state: failed ? "failed" : "done" };
}

/** This account's conversations, newest first. Anything unreadable is left out. */
export function readConversations(userId: string): Conversation[] {
  return readStore(userId).conversations;
}

export function isDeleted(userId: string, id: string): boolean {
  return readStore(userId).deleted.includes(id);
}

/**
 * Put `turn` into conversation `c` as stored now (see the rule at the top) and keep
 * the conversation as the newest. Past the limits the oldest go first; when the
 * browser refuses (storage full, private browsing), the oldest go one by one until
 * it takes the rest. `conversation` is what is stored now, or null if nothing could
 * be; `deleted` says the conversation was deleted, so nothing was saved.
 */
export function saveTurn(userId: string, c: Conversation, turn: SavedTurn): { list: Conversation[]; conversation: Conversation | null; deleted: boolean } {
  const store = readStore(userId);
  if (store.deleted.includes(c.id)) return { list: store.conversations, conversation: null, deleted: true };
  const base = store.conversations.find((o) => o.id === c.id) ?? c;
  const turns = base.turns.some((t) => t.id === turn.id) ? base.turns.map((t) => (t.id === turn.id ? turn : t)) : [...base.turns, turn];
  const next = fit({ ...base, at: Date.now(), turns });
  const all = [next, ...store.conversations.filter((o) => o.id !== c.id)].slice(0, KEEP.conversations);
  for (let n = all.length; n > 0; n--) {
    if (write(userId, { conversations: all.slice(0, n), deleted: store.deleted })) return { list: all.slice(0, n), conversation: next, deleted: false };
  }
  return { list: store.conversations, conversation: null, deleted: false };
}

export function deleteConversation(userId: string, id: string): Conversation[] {
  const store = readStore(userId);
  write(userId, { conversations: store.conversations.filter((c) => c.id !== id), deleted: [id, ...store.deleted].slice(0, KEEP.deleted) });
  return readConversations(userId);
}

/** "Delete all": the list stays, empty, remembering what was in it so no other tab writes it back. */
export function deleteAllConversations(userId: string): Conversation[] {
  const store = readStore(userId);
  write(userId, { conversations: [], deleted: [...store.conversations.map((c) => c.id), ...store.deleted].slice(0, KEEP.deleted) });
  return readConversations(userId);
}

/**
 * Everything this browser keeps for one account, for when it signs out: nothing of
 * it is left in this tab, and every tab of this browser drops what it holds of it.
 */
export function forgetConversations(userId: string): void {
  attempt(() => window.localStorage.removeItem(listKey(userId)));
  attempt(() => window.localStorage.removeItem(writingKey(userId)));
  // The question list an earlier version kept.
  attempt(() => window.localStorage.removeItem(`vf_recent_${userId}`));
  attempt(() => window.sessionStorage.removeItem(openKey(userId)));
  window.dispatchEvent(new CustomEvent(FORGOTTEN_EVENT, { detail: userId }));
}

/** A storage event from another tab that means this account's conversations were forgotten there. */
export function wasForgotten(userId: string, e: Pick<StorageEvent, "key" | "newValue">): boolean {
  return e.key === null || (e.key === listKey(userId) && e.newValue === null);
}

/** The conversation open in this tab, so that a reload brings it back. A new tab has none. */
export function openHere(userId: string): string | null {
  try {
    return window.sessionStorage.getItem(openKey(userId));
  } catch {
    return null;
  }
}

export function keepOpenHere(userId: string, id: string | null): void {
  attempt(() => (id ? window.sessionStorage.setItem(openKey(userId), id) : window.sessionStorage.removeItem(openKey(userId))));
}

/** This page is still writing the answer to `turnId`. Said every BEAT_MS while it is. */
export function markWriting(userId: string, turnId: string): void {
  const now = Date.now();
  const marks = Object.fromEntries(Object.entries(readWriting(userId)).filter(([, at]) => now - at < ALIVE_MS));
  marks[turnId] = now;
  attempt(() => window.localStorage.setItem(writingKey(userId), JSON.stringify(marks)));
}

export function doneWriting(userId: string, turnId: string): void {
  const marks = readWriting(userId);
  if (!(turnId in marks)) return;
  delete marks[turnId];
  attempt(() => (Object.keys(marks).length
    ? window.localStorage.setItem(writingKey(userId), JSON.stringify(marks))
    : window.localStorage.removeItem(writingKey(userId))));
}

/** Another page is writing the answer to `turnId` right now. */
export function beingWritten(userId: string, turnId: string): boolean {
  const at = readWriting(userId)[turnId];
  return at !== undefined && Date.now() - at < ALIVE_MS;
}

function readWriting(userId: string): Record<string, number> {
  try {
    const marks: unknown = JSON.parse(window.localStorage.getItem(writingKey(userId)) ?? "{}");
    return isRecord(marks) ? Object.fromEntries(Object.entries(marks).filter((e): e is [string, number] => isNumber(e[1]))) : {};
  } catch {
    return {};
  }
}

function readStore(userId: string): Store {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(listKey(userId)) ?? "null");
    if (!isRecord(stored) || stored.version !== VERSION || !Array.isArray(stored.conversations)) return { conversations: [], deleted: [] };
    const conversations = stored.conversations
      .map(conversation)
      .filter((c): c is Conversation => c !== null)
      .sort((a, b) => b.at - a.at)
      .slice(0, KEEP.conversations);
    return { conversations, deleted: Array.isArray(stored.deleted) ? stored.deleted.filter(isText) : [] };
  } catch {
    return { conversations: [], deleted: [] };
  }
}

function write(userId: string, store: Store): boolean {
  try {
    window.localStorage.setItem(listKey(userId), JSON.stringify({ version: VERSION, ...store }));
    return true;
  } catch {
    return false;
  }
}

function attempt(f: () => void): void {
  try {
    f();
  } catch {
    // Storage is blocked: there is nothing to keep or remove.
  }
}

/**
 * One conversation within KEEP.chars. Only the last answer shows its passages, so
 * the passages of earlier turns go first, then whole turns, oldest first. The last
 * turn always stays.
 */
function fit(c: Conversation): Conversation {
  const turns = c.turns.map((t) => ({ ...t, sources: t.sources.map(slim) }));
  const size = (t: SavedTurn) => JSON.stringify(t).length;
  let total = turns.reduce((n, t) => n + size(t), 0);
  for (let i = 0; i < turns.length - 1 && total > KEEP.chars; i++) {
    const bare = { ...turns[i], sources: [] };
    total += size(bare) - size(turns[i]);
    turns[i] = bare;
  }
  let first = 0;
  while (first < turns.length - 1 && total > KEEP.chars) total -= size(turns[first++]);
  return { ...c, turns: turns.slice(first) };
}

/** What a passage card and its citation need, and no more: not where the file sits on the server. */
function slim(p: RetrievalResult): RetrievalResult {
  return {
    text: p.text, chunk_id: p.chunk_id ?? null, doc_id: p.doc_id ?? null, document_name: p.document_name ?? null,
    page_number: p.page_number ?? null, chunk_index: p.chunk_index ?? null, hybrid_score: p.hybrid_score, rrf_score: p.rrf_score,
    vector_rank: p.vector_rank ?? null, bm25_rank: p.bm25_rank ?? null, rerank_score: p.rerank_score ?? null, metadata: {},
  };
}

// Reading back: storage may hold anything (another version, a hand edit), so each
// conversation is checked whole and left out if any part of it is not as written.

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

const isText = (x: unknown): x is string => typeof x === "string";
const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const orNull = <T,>(x: unknown, is: (y: unknown) => y is T): x is T | null | undefined => x == null || is(x);

function passage(x: unknown): RetrievalResult | null {
  if (!isRecord(x) || !isText(x.text) || !isNumber(x.hybrid_score)) return null;
  const texts = [x.chunk_id, x.doc_id, x.document_name].every((v) => orNull(v, isText));
  const numbers = [x.rrf_score, x.page_number, x.chunk_index, x.vector_rank, x.bm25_rank, x.rerank_score].every((v) => orNull(v, isNumber));
  return texts && numbers ? slim(x as unknown as RetrievalResult) : null;
}

function turn(x: unknown): SavedTurn | null {
  if (!isRecord(x) || !isText(x.id) || !isText(x.question) || !isText(x.answer) || !orNull(x.searchQuery, isText) || !orNull(x.error, isText)) return null;
  if ((x.mode !== "answer" && x.mode !== "passages") || (x.state !== "asking" && x.state !== "done" && x.state !== "failed")) return null;
  const sources = Array.isArray(x.sources) ? x.sources.map(passage) : [null];
  if (sources.includes(null)) return null;
  return {
    id: x.id, question: x.question, mode: x.mode, answer: x.answer, sources: sources as RetrievalResult[], searchQuery: x.searchQuery ?? null, state: x.state,
    ...(isText(x.error) && { error: x.error }), ...((x.cutShort === "room" || x.cutShort === "stopped") && { cutShort: x.cutShort }),
  };
}

function conversation(x: unknown): Conversation | null {
  if (!isRecord(x) || !isText(x.id) || !isNumber(x.at) || !Array.isArray(x.turns) || !x.turns.length) return null;
  const lookIn = x.lookIn === null ? null : isRecord(x.lookIn) && isText(x.lookIn.id) && orNull(x.lookIn.name, isText) ? { id: x.lookIn.id, name: x.lookIn.name ?? null } : undefined;
  const turns = x.turns.map(turn);
  if (lookIn === undefined || turns.includes(null)) return null;
  return { id: x.id, at: x.at, lookIn, turns: turns as SavedTurn[] };
}
