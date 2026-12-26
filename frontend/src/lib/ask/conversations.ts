import type { ConversationSyncRequest, ConversationSyncResponse, KeptConversation, RetrievalResult, SentConversation } from "@/lib/api";
import type { CutShort } from "@/lib/hooks/useStreamingAsk";
import { deletedFromOldCopy } from "@/lib/carryOver";
import type { Mode } from "./AskContext";
import { forgetPending } from "./pendingQuestion";
import type { AskedThrough } from "./pipelines";

/*
 * This browser's copy of the conversations kept with the account, one list per
 * account. The page works from it, so a reload brings a conversation back at once;
 * sync.ts brings it and the account's together, so that every device has the same.
 * Nothing here throws. What the browser refuses to store (it is full, or storage is
 * blocked) is held by this page instead, and is read, listed and handed in to the account
 * like the rest: see `held`.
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
  /** Asked once more: the turn it was asked in first, so that it is read in the light of what came before that one. Only this browser knows. */
  again?: string;
  /** The pipeline of this account that it was asked through. Not there: as the site does it. */
  pipeline?: AskedThrough;
  /** The server has it. */
  kept?: true;
}

export interface Conversation {
  id: string;
  /** When it was last asked in, in milliseconds. */
  at: number;
  /** The file it was limited to, by name too, for when the file is gone. */
  lookIn: { id: string; name: string | null } | null;
  turns: SavedTurn[];
  /** The version of it that this browser has from the server; none until it is there. */
  rev?: number;
}

/** How much is kept, here as on the server (src/conversations.py): whole conversations, characters of stored text in one, and ids of deleted ones. */
export const KEEP = { conversations: 30, chars: 100_000, deleted: 100 } as const;
/** About how many characters are sent at once. A serverless host takes a few megabytes. */
const SEND_CHARS = 300_000;
/** A tab writing an answer says so this often; a mark older than ALIVE_MS is from a tab that has gone. */
export const BEAT_MS = 3_000;
const ALIVE_MS = 10_000;
/** Told within this tab when an account's conversations are forgotten (other tabs hear the storage event). */
export const FORGOTTEN_EVENT = "rag:conversations-forgotten";
const VERSION = 1;

/** The console hears once what this browser refused, and why: it is asked again and again. */
const heard = new Set<string>();
function complain(what: string, cause?: unknown): void {
  if (heard.has(what)) return;
  heard.add(what);
  console.warn(what, ...(cause === undefined ? [] : [cause]));
}

interface Store {
  conversations: Conversation[];
  /** Deleted conversations, newest first, so that no tab writes one back. */
  deleted: string[];
}

/**
 * What this browser refused, by account: the whole list as this page has it, and what was in storage beside it then. It
 * lasts as long as the page, and goes as soon as the browser takes all of it again.
 */
const held = new Map<string, { store: Store; beside: string | null }>();

const listKey = (userId: string) => `rag_conversations_${userId}`;
const writingKey = (userId: string) => `rag_writing_${userId}`;
const openKey = (userId: string) => `rag_open_conversation_${userId}`;
const lookInKey = (userId: string) => `rag_look_in_${userId}`;

/** For conversations and turns: unique within one account, on all its devices. */
export function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A question that waits for its answer. */
export function newTurn(question: string, mode: Mode, again?: string): SavedTurn {
  return { id: newId(), question, mode, answer: "", sources: [], searchQuery: null, state: "asking", ...(again && { again }) };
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
 * the conversation as the newest. Past the limits the oldest go first. `conversation`
 * is what is kept now; `deleted` says it was deleted, so nothing was saved.
 */
export function saveTurn(userId: string, c: Conversation, turn: SavedTurn): { list: Conversation[]; conversation: Conversation; deleted: false } | { list: Conversation[]; conversation: null; deleted: true } {
  const store = readStore(userId);
  if (store.deleted.includes(c.id)) return { list: store.conversations, conversation: null, deleted: true };
  const base = store.conversations.find((o) => o.id === c.id) ?? c;
  const turns = base.turns.some((t) => t.id === turn.id) ? base.turns.map((t) => (t.id === turn.id ? turn : t)) : [...base.turns, turn];
  const next = fit({ ...base, at: Date.now(), turns });
  const list = keep(userId, { conversations: [next, ...store.conversations.filter((o) => o.id !== c.id)], deleted: store.deleted });
  return { list, conversation: next, deleted: false };
}

/**
 * Keep the most recent of `conversations`, newest first, and return them. Storage gets as many as this browser takes, the
 * page holds all of them if that is not everyone. When not even the newest fits, what was in storage stays there, unless
 * something was taken out of the list (`shorter`): that must not come back with the next reload.
 */
function keep(userId: string, { conversations, deleted }: Store, shorter = false): Conversation[] {
  const store: Store = { conversations: conversations.slice(0, KEEP.conversations), deleted };
  deletedFromOldCopy(userId, deleted);
  const all = store.conversations.length;
  let n = all;
  while (n >= (shorter ? 0 : 1) && !write(userId, { conversations: store.conversations.slice(0, n), deleted })) n--;
  if (n === all) held.delete(userId);
  else held.set(userId, { store, beside: storedList(userId) });
  return store.conversations;
}

/** The conversations with an answer that only this page has: the browser refused it, and the account does not have it. */
export function onlyHere(userId: string): string[] {
  if (!held.has(userId)) return [];
  const there = new Set(storeFrom(storedList(userId)).conversations.flatMap((c) => c.turns.filter(({ state }) => state !== "asking").map((t) => t.id)));
  return readConversations(userId).filter((c) => c.turns.some((t) => t.state !== "asking" && !t.kept && !there.has(t.id))).map((c) => c.id);
}

export function deleteConversation(userId: string, id: string): void {
  const store = readStore(userId);
  keep(userId, { conversations: store.conversations.filter((c) => c.id !== id), deleted: [id, ...store.deleted].slice(0, KEEP.deleted) }, true);
}

/** "Delete all": the list stays, empty, remembering what was in it so no other tab writes it back. */
export function deleteAllConversations(userId: string): void {
  const store = readStore(userId);
  keep(userId, { conversations: [], deleted: [...store.conversations.map((c) => c.id), ...store.deleted].slice(0, KEEP.deleted) }, true);
}

/**
 * What the server is asked: the version of each conversation this browser has from
 * it, and the answers it does not have yet. A question still waiting for its answer
 * stays here. With a lot to send, some of it is left for the next request.
 */
export function toSend(userId: string): ConversationSyncRequest {
  const have: Record<string, number> = {};
  const changed: SentConversation[] = [];
  let size = 0;
  for (const c of readConversations(userId)) {
    if (c.rev !== undefined) have[c.id] = c.rev;
    const turns = c.turns.flatMap((t, i) => (t.kept || t.state === "asking" ? [] : [{
      id: t.id, question: clean(t.question), mode: t.mode, answer: clean(t.answer), state: t.state, error: t.error === undefined ? null : clean(t.error),
      cut_short: t.cutShort ?? null, search_query: t.searchQuery === null ? null : clean(t.searchQuery),
      sources: t.sources.map((p) => ({
        chunk_id: p.chunk_id, doc_id: p.doc_id, hybrid_score: p.hybrid_score, rrf_score: p.rrf_score,
        vector_rank: p.vector_rank, bm25_rank: p.bm25_rank, rerank_score: p.rerank_score,
      })),
      before: c.turns.slice(i + 1).find((later) => later.kept)?.id ?? null,
      ...(t.pipeline && { pipeline: { id: t.pipeline.id, name: clean(t.pipeline.name) } }),
    }]));
    if (!turns.length || size >= SEND_CHARS) continue;
    const one: SentConversation = { id: c.id, at: c.at, look_in: c.lookIn && { id: c.lookIn.id, name: c.lookIn.name && clean(c.lookIn.name) }, turns };
    size += JSON.stringify(one).length;
    changed.push(one);
  }
  return { have, changed };
}

/** Without half an emoji, which the server cannot read and would refuse everything for. */
const clean = (text: string): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(new TextEncoder().encode(text));

/**
 * Put what the server answered to `sent` into what is stored now. That may have moved
 * on meanwhile: a turn asked since then stays, and is sent the next time. Says whether
 * anything changed.
 */
export function takeIn(userId: string, sent: ConversationSyncRequest, got: ConversationSyncResponse): boolean {
  const store = readStore(userId);
  const now = new Map(store.conversations.map((c) => [c.id, c]));
  const handedIn = new Map(sent.changed.map((c) => [c.id, new Set(c.turns.map((t) => t.id))]));
  for (const c of got.conversations) {
    const theirs = store.deleted.includes(c.id) ? null : fromServer(c);
    if (theirs) now.set(c.id, fit(joined(theirs, now.get(c.id), handedIn.get(c.id))));
  }
  for (const [id, rev] of Object.entries(got.saved)) {
    const c = now.get(id);
    if (!c) continue;
    const turns = c.turns.map((t) => (handedIn.get(id)?.has(t.id) ? { ...t, kept: true as const } : t));
    now.set(id, { ...c, rev: Math.max(rev, c.rev ?? 0), turns });
  }
  for (const id of got.deleted) now.delete(id);
  for (const id of got.dropped) {
    const c = now.get(id);
    // Said of the version this request named. Another tab may have handed it in again
    // since then, and what it was told stands.
    if (!c || c.rev !== sent.have[id]) continue;
    // One the server had let go before gets all of it again, if there is something new
    // in it: a turn not handed in yet, or an answer being written this moment, whose
    // question must not go from under it. One that was new to the server was read, and
    // there was no room.
    const read = id in sent.have ? undefined : handedIn.get(id);
    const more = c.turns.some((t) => (t.state === "asking" ? beingWritten(userId, t.id) : !t.kept && !read?.has(t.id)));
    if (more) now.set(id, { ...c, rev: undefined, turns: c.turns.map((t) => ({ ...t, kept: undefined })) });
    else now.delete(id);
  }
  const next: Store = {
    conversations: [...now.values()].sort((a, b) => b.at - a.at),
    deleted: [...new Set([...got.deleted, ...store.deleted])].slice(0, KEEP.deleted),
  };
  if (JSON.stringify(next) === JSON.stringify(store)) return false; // other tabs hear of every write
  keep(userId, next, true);
  return true;
}

/**
 * The server's copy with what only this browser has: turns the server has yet to get,
 * where they were asked, and the passages of an answer as they were shown, as long as it
 * has them. Of the turns the server has `read`, those missing from its copy made room for later ones.
 */
function joined(theirs: Conversation, mine: Conversation | undefined, read: Set<string> | undefined): Conversation {
  if (!mine) return theirs;
  if ((mine.rev ?? -1) >= (theirs.rev ?? 0)) return mine; // another tab was told something newer meanwhile
  const turns = theirs.turns.map((t) => {
    const own = mine.turns.find((m) => m.id === t.id && m.state !== "asking");
    return own ? { ...own, sources: own.sources.length ? own.sources : t.sources, kept: true as const } : t;
  });
  putIn(turns, mine.turns, (t) => !t.kept && !read?.has(t.id));
  return { ...theirs, at: turns.every((t) => t.kept) ? theirs.at : Math.max(theirs.at, mine.at), turns };
}

/** Put the turns of `from` that `turns` does not have where they were asked, as far as they are `wanted`. */
function putIn(turns: SavedTurn[], from: readonly SavedTurn[], wanted: (t: SavedTurn) => boolean): void {
  const has = (id: string) => turns.some((t) => t.id === id);
  from.forEach((t, i) => {
    if (!wanted(t) || has(t.id)) return;
    const next = from.slice(i + 1).find((later) => has(later.id));
    turns.splice(next ? turns.findIndex((o) => o.id === next.id) : turns.length, 0, t);
  });
}

/** What another tab has stored since, with what this page holds. */
function together(there: Store, here: Store): Store {
  const deleted = [...new Set([...there.deleted, ...here.deleted])].slice(0, KEEP.deleted);
  const all = new Map(there.conversations.map((c) => [c.id, c]));
  for (const c of here.conversations) {
    const other = all.get(c.id);
    all.set(c.id, other ? ofBoth(other, c) : c);
  }
  const conversations = [...all.values()].filter((c) => !deleted.includes(c.id)).sort((a, b) => b.at - a.at).slice(0, KEEP.conversations);
  return { conversations, deleted };
}

/** One conversation from two copies in this browser: the one that knows more of the account's, with the other's answers put in. */
function ofBoth(a: Conversation, b: Conversation): Conversation {
  const [base, other] = (b.rev ?? -1) > (a.rev ?? -1) ? [b, a] : [a, b];
  const turns = base.turns.map((t) => {
    const twin = other.turns.find((o) => o.id === t.id);
    if (!twin || t.kept) return t;
    return twin.kept || t.state === "asking" ? twin : t;
  });
  putIn(turns, other.turns, (t) => !t.kept);
  return fit({ ...base, at: Math.max(a.at, b.at), turns });
}

const fromServer = (c: KeptConversation): Conversation | null => conversation({
  id: c.id, at: c.at, rev: c.rev, lookIn: c.look_in,
  turns: c.turns.map((t) => ({ ...t, cutShort: t.cut_short, searchQuery: t.search_query, kept: true })),
});

/**
 * Everything this browser keeps for one account, for when it signs out: nothing of
 * it is left in this tab, and every tab of this browser drops what it holds of it.
 */
export function forgetConversations(userId: string): void {
  held.delete(userId);
  attempt(() => window.localStorage.removeItem(listKey(userId)));
  attempt(() => window.localStorage.removeItem(writingKey(userId)));
  attempt(() => window.sessionStorage.removeItem(openKey(userId)));
  attempt(() => window.sessionStorage.removeItem(lookInKey(userId)));
  forgetPending();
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

/** The file chosen under "Look in" in this tab, so that a reload keeps the choice. Null: all files. */
export function lookInHere(userId: string): Conversation["lookIn"] {
  try {
    return fileIn(JSON.parse(window.sessionStorage.getItem(lookInKey(userId)) ?? "null")) ?? null;
  } catch {
    return null;
  }
}

export function keepLookInHere(userId: string, file: Conversation["lookIn"]): void {
  attempt(() => (file ? window.sessionStorage.setItem(lookInKey(userId), JSON.stringify(file)) : window.sessionStorage.removeItem(lookInKey(userId))));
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

/** The list as it lies in this browser's storage; null when there is none, or it is blocked. */
function storedList(userId: string): string | null {
  try {
    return window.localStorage.getItem(listKey(userId));
  } catch (cause) {
    complain("This browser does not let the page read its storage.", cause);
    return null;
  }
}

function readStore(userId: string): Store {
  const list = storedList(userId);
  const mine = held.get(userId);
  if (!mine) return storeFrom(list);
  if (list === mine.beside) return mine.store;
  if (list !== null) return together(storeFrom(list), mine.store);
  held.delete(userId); // it was there, and another tab has forgotten this account
  return storeFrom(null);
}

function storeFrom(list: string | null): Store {
  try {
    const stored: unknown = JSON.parse(list ?? "null");
    if (!isRecord(stored) || stored.version !== VERSION || !Array.isArray(stored.conversations)) return { conversations: [], deleted: [] };
    const whole = stored.conversations.map(conversation).filter((c): c is Conversation => c !== null);
    if (whole.length < stored.conversations.length) complain("Some of the conversations in this browser are not as they were written, and are left out.");
    const conversations = whole
      .sort((a, b) => b.at - a.at)
      .slice(0, KEEP.conversations);
    return { conversations, deleted: Array.isArray(stored.deleted) ? stored.deleted.filter(isText) : [] };
  } catch (cause) {
    complain("The conversations in this browser could not be read. Those of the account come back with the next sync.", cause);
    return { conversations: [], deleted: [] };
  }
}

function write(userId: string, store: Store): boolean {
  try {
    window.localStorage.setItem(listKey(userId), JSON.stringify({ version: VERSION, ...store }));
    return true;
  } catch (cause) {
    complain("This browser refused to store a conversation.", cause);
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
 * One conversation within KEEP.chars. The passages of the earliest answers go first,
 * which the page says where they were, then whole turns, oldest first. The last turn
 * always stays.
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
    text: p.text, chars: p.chars ?? null, chunk_id: p.chunk_id ?? null, doc_id: p.doc_id ?? null, document_name: p.document_name ?? null,
    page_number: p.page_number ?? null, chunk_index: p.chunk_index ?? null, hybrid_score: p.hybrid_score, rrf_score: p.rrf_score,
    vector_rank: p.vector_rank ?? null, bm25_rank: p.bm25_rank ?? null, rerank_score: p.rerank_score ?? null, metadata: {},
    ...(p.begins_mid_word === true && { begins_mid_word: true }),
    ...(p.cut_since === true && { cut_since: true }),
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
  const numbers = [x.chars, x.rrf_score, x.page_number, x.chunk_index, x.vector_rank, x.bm25_rank, x.rerank_score].every((v) => orNull(v, isNumber));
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
    ...(isText(x.again) && { again: x.again }), ...(isRecord(x.pipeline) && isText(x.pipeline.id) && isText(x.pipeline.name) && { pipeline: { id: x.pipeline.id, name: x.pipeline.name } }),
    ...(x.kept === true && { kept: true }),
  };
}

/** The file that a conversation or a choice is limited to. Undefined where it is not one. */
const fileIn = (x: unknown): NonNullable<Conversation["lookIn"]> | undefined =>
  isRecord(x) && isText(x.id) && orNull(x.name, isText) ? { id: x.id, name: x.name ?? null } : undefined;

function conversation(x: unknown): Conversation | null {
  if (!isRecord(x) || !isText(x.id) || !isNumber(x.at) || !Array.isArray(x.turns) || !x.turns.length) return null;
  const lookIn = x.lookIn === null ? null : fileIn(x.lookIn);
  const turns = x.turns.map(turn);
  if (lookIn === undefined || turns.includes(null)) return null;
  return { id: x.id, at: x.at, lookIn, turns: turns as SavedTurn[], ...(isNumber(x.rev) && { rev: x.rev }) };
}
