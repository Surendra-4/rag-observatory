import { vi } from "vitest";
import {
  ApiError, conversationsApi, type ConversationSyncRequest, type ConversationSyncResponse, type KeptConversation, type RetrievalResult, type SentTurn,
} from "@/lib/api";
import { getToken, setToken, tokenAccount } from "@/lib/auth/token";

/** Sign `account` in, as far as this browser can tell: the server alone checks a signature. */
export function signInAs(account: string): void {
  const part = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  setToken(`${part({ alg: "HS256" })}.${part({ sub: account, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`);
}

interface Row {
  rev: number;
  at: number;
  lookIn: KeptConversation["look_in"];
  /** None once it is deleted. */
  turns: SentTurn[] | null;
}

const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/**
 * The server's side of conversations, by the rules of src/conversations.py, for
 * whichever account the session token in use belongs to.
 */
export class AccountServer {
  /** Every exchange asked for, in order. */
  asked: ConversationSyncRequest[] = [];
  /** Requests get no answer. */
  down = false;
  /** Some rows do not open. */
  unreadable = false;
  /** How many conversations go into one answer. */
  perAnswer = 30;
  private rows: Record<string, Map<string, Row>> = {};
  private rev = 1000;
  private gate: Promise<void> | null = null;

  constructor(private library: RetrievalResult[] = []) {
    vi.spyOn(conversationsApi, "syncConversations").mockImplementation((body) => {
      this.asked.push(copy(body));
      return this.reply(() => this.sync(copy(body)));
    });
    vi.spyOn(conversationsApi, "deleteConversation").mockImplementation((id) => this.reply(() => this.remove([id])));
    vi.spyOn(conversationsApi, "deleteAllConversations").mockImplementation(() => this.reply(() => this.remove([...this.mine().keys()])));
  }

  /** From now on requests are dealt with as they come, but answered only once the returned function is called. */
  hold(): () => void {
    let open = () => {};
    this.gate = new Promise((resolve) => { open = resolve; });
    return () => { this.gate = null; open(); };
  }

  /** The questions kept for `account`, by conversation, the latest first. */
  questions(account: string): string[][] {
    return this.newest(this.of(account)).map(([, row]) => row.turns!.map((t) => t.question));
  }

  forgetFile(docId: string): void {
    this.library = this.library.filter((p) => p.doc_id !== docId);
  }

  private async reply<T>(work: () => T): Promise<T> {
    if (this.down) throw new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" });
    const answer = copy(work());
    await this.gate;
    return answer;
  }

  private of = (account: string) => (this.rows[account] ??= new Map());
  private mine = () => this.of(tokenAccount(getToken()) ?? "nobody");
  private newest = (rows: Map<string, Row>) => [...rows].filter(([, row]) => row.turns).sort(([, a], [, b]) => b.at - a.at);

  private remove(ids: string[]) {
    for (const id of ids) this.mine().set(id, { rev: ++this.rev, at: 0, lookIn: null, turns: null });
    return { deleted: true };
  }

  private sync({ have, changed }: ConversationSyncRequest): ConversationSyncResponse {
    const rows = this.mine();
    const answer: ConversationSyncResponse = { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: this.unreadable, more: false, request_id: "r" };
    for (const sent of changed) {
      const row = rows.get(sent.id);
      if (!row && !(sent.id in have)) {
        rows.set(sent.id, { rev: ++this.rev, at: sent.at, lookIn: sent.look_in, turns: merged([], sent.turns) });
        answer.saved[sent.id] = this.rev;
      } else if (row?.turns) {
        const hasTheRest = have[sent.id] === row.rev;
        const turns = merged(row.turns, sent.turns);
        if (turns.length > row.turns.length) Object.assign(row, { rev: ++this.rev, at: Math.max(row.at, sent.at), turns });
        if (hasTheRest) answer.saved[sent.id] = row.rev;
      }
    }
    for (const [id] of this.newest(rows).slice(30)) {
      rows.delete(id);
      delete answer.saved[id];
    }
    for (const id of new Set([...Object.keys(have), ...changed.map((c) => c.id)])) {
      if (!rows.has(id)) answer.dropped.push(id);
      else if (!rows.get(id)!.turns) answer.deleted.push(id);
    }
    const missing = this.newest(rows).filter(([id, row]) => row.rev !== have[id] && row.rev !== answer.saved[id]);
    answer.more = missing.length > this.perAnswer;
    answer.conversations = missing.slice(0, this.perAnswer).map(([id, { rev, at, lookIn, turns }]) => ({
      id, rev, at, look_in: lookIn, turns: turns!.map(({ before: _, ...t }) => ({ ...t, sources: t.sources.map((p) => this.asItIsNow(p)) })),
    }));
    return answer;
  }

  private asItIsNow(p: SentTurn["sources"][number]): RetrievalResult {
    const { text = "", document_name = null, page_number = null, chunk_index = null } = this.library.find((l) => l.chunk_id === p.chunk_id) ?? {};
    return { ...p, text, document_name, page_number, chunk_index } as RetrievalResult;
  }
}

function merged(here: SentTurn[], sent: SentTurn[]): SentTurn[] {
  const turns = [...here];
  for (const one of sent) {
    if (turns.some((t) => t.id === one.id)) continue;
    const place = turns.findIndex((t) => t.id === one.before);
    turns.splice(place < 0 ? turns.length : place, 0, one);
  }
  return turns.map((t, i) => (i < turns.length - 1 ? { ...t, sources: [] } : t));
}
