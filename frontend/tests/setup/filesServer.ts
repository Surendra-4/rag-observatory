import type { DocumentSummary, IngestTextRequest, StatusResponse } from "@/lib/api";
import type { ChunkPreview, ChunkPreviewRequest, DocumentInNumbers, StudySetup } from "@/lib/api/study";
import { held, json, packed, standInForFetch, vectorOf, DIM, type Sent } from "../unit/studyServer";

/** A file as the server keeps it. Its passages decide every number the server gives about it. */
export interface StoredFile {
  id: string;
  name: string | null;
  /** What read it; null for text that was pasted in. */
  format: string | null;
  passages: Array<{ text: string; page: number | null }>;
  shared?: boolean;
  added?: number;
  source?: string | null;
  /** Another embedding model made its vectors. */
  wordsOnly?: boolean;
}

/** The most characters of one passage that the server sends. */
const MOST_SENT = 20_000;

/** A text of `count` passages without anything in common. */
export const plainPassages = (count: number): StoredFile["passages"] =>
  Array.from({ length: count }, (_, i) => ({ text: `This is passage number ${i + 1} of its file.`, page: null }));

export const SETUP: StudySetup = {
  hosted: true,
  cut: { chunk_size: 500, overlap: 50 },
  embedding: { model: "all-MiniLM-L6-v2", dimension: 384, normalized: true },
  search: {
    passages_fetched: 10, merge_constant: 60, question_rewriting: { on: false, methods: ["multi_query"], follow_ups: true },
    second_reading: { on: false, model: "ms-marco-MiniLM-L-6-v2" }, passages_sent: 5,
  },
  chat_model: null,
  limits: { largest_file_bytes: 32 * 1024 * 1024, passages_per_account: 1000, passages_in_all: 3000 },
  left_out: [],
};

const NOTE = "These are the sizes this server uses now. The ones used when this file was added are not stored.";

/** Cuts at every `chunk_size` characters, and lets each passage begin with the end of the one before, as the real one does. */
function cut({ text, chunk_size, overlap }: ChunkPreviewRequest): ChunkPreview {
  const passages: ChunkPreview["passages"] = [];
  for (let from = 0; from < text.length; from += chunk_size) {
    const piece = text.slice(Math.max(0, from - overlap), from + chunk_size).trim();
    passages.push({ index: passages.length, text: piece, chars: piece.length });
  }
  return { chunk_size, overlap, count: passages.length, passages };
}

const refused = (status: number, message: string) => json({ code: `http_${status}`, message }, status);

/** What the server says of one person's files. It takes the place of `fetch` until the test gives that back. */
export class FilesServer {
  /** Every request, in the order they left. */
  readonly sent: Sent[];
  setup = SETUP;
  sizes = SETUP.cut;
  /** How many files the other people on the server have. Only the admin is told. */
  others = 0;
  isAdmin = false;
  /** How many stored indexes a delete leaves some text in. */
  notCleaned = 0;
  /** The index of the server that searches go through. */
  indexInUse: string | null = null;
  /** By request ("GET /documents"): what comes instead of the answer. */
  private instead = new Map<string, () => Response | Promise<Response>>();
  private until = new Map<string, Promise<void>>();

  constructor(public files: StoredFile[]) {
    this.sent = standInForFetch(async (s) => {
      const path = s.path.replace("/api/v1", "");
      const request = `${s.method} ${path}`;
      await this.until.get(request);
      return this.instead.get(request)?.() ?? this.answer(s, path);
    });
  }

  /** This request is refused, with this for a reason: from now on, or only the next few `times`. */
  refuse(request: string, message: string, status = 500, times = Infinity) {
    this.instead.set(request, () => {
      if (--times <= 0) this.instead.delete(request);
      return refused(status, message);
    });
  }

  /** From now on this request gets no answer. */
  keepWaiting(request: string) {
    this.instead.set(request, () => new Promise(() => {}));
  }

  /** This request waits until what comes back is called, and is then answered as things stand. */
  holdBack(request: string): () => void {
    const { promise, give } = held<void>();
    this.until.set(request, promise);
    return () => { this.until.delete(request); give(); };
  }

  /** From now on the answer to this request breaks off on its way. */
  breakOff(request: string) {
    this.instead.set(request, () => new Response('{"documents": [{"doc_', { status: 200, headers: { "Content-Type": "application/json" } }));
  }

  /** Everything is answered again. */
  recover() {
    this.instead.clear();
  }

  /** The requests of one kind that left so far. */
  requests(method: string, path: string): Sent[] {
    return this.sent.filter((s) => s.method === method && s.path === `/api/v1${path}`);
  }

  private answer(s: Sent, path: string): Response | object {
    const [, room, id, part] = path.split("/");
    if (path === "/documents") return this.list();
    if (path === "/status") return { documents_ingested: this.files.length + (this.isAdmin ? this.others : 0), max_upload_bytes: this.setup.limits.largest_file_bytes, hosted: true, active_index_name: this.indexInUse } as StatusResponse;
    if (path === "/study/setup") return this.setup;
    if (path === "/study/chunk-preview") return cut(s.body as ChunkPreviewRequest);
    if (path === "/lab/vectors") return this.vectors(s.query);
    if (path === "/ingest/text") return this.paste(s.body as IngestTextRequest);
    if (path === "/index" && s.method === "DELETE") {
      this.files = [];
      return { cleared: true, kept_of_others: 0, not_cleaned: this.notCleaned };
    }
    if (room !== "documents") return refused(404, "No such address.");
    const file = this.files.find((f) => f.id === decodeURIComponent(id));
    if (!file) return refused(404, "No such document.");
    if (s.method === "DELETE") {
      this.files = this.files.filter((f) => f !== file);
      return { deleted: true, doc_id: file.id, chunks_removed: file.passages.length, not_cleaned: this.notCleaned };
    }
    return part === "passages" ? this.passages(file, s.query) : this.numbers(file);
  }

  private paste({ documents, metadatas }: IngestTextRequest) {
    documents.forEach((text, i) => this.files.push({ id: `pasted_${i}`, name: String(metadatas?.[i]?.document_name), format: null, passages: [{ text, page: null }], source: null }));
    return { successes: documents, failures: [], chunks: documents.length, documents_ingested: this.files.length };
  }

  private list() {
    const documents = this.files.map((f): DocumentSummary => ({
      doc_id: f.id, document_name: f.name, source_path: f.source === undefined ? `/tmp/rag_upload_ab12cd34/${f.name}` : f.source, chunk_count: f.passages.length,
      shared: !!f.shared, can_delete: !f.shared || this.isAdmin, added_at: f.added ?? null, words_only: !!f.wordsOnly,
    }));
    return { documents, total_documents: documents.length, total_chunks: documents.reduce((n, d) => n + d.chunk_count, 0) };
  }

  private numbers(f: StoredFile): DocumentInNumbers {
    const lengths = f.passages.map((p) => p.text.length);
    const pages = new Set(f.passages.map((p) => p.page).filter((p) => p !== null));
    return {
      doc_id: f.id, document_name: f.name, visibility: f.shared ? "shared" : "private", added_at: f.added ?? null, format: f.format,
      pages: pages.size || null, passages: lengths.length, characters: lengths.reduce((n, chars) => n + chars, 0),
      shortest_passage: Math.min(...lengths), longest_passage: Math.max(...lengths), cut: { ...this.sizes, note: NOTE }, words_only: !!f.wordsOnly,
    };
  }

  private passages(f: StoredFile, query: URLSearchParams) {
    const [offset, limit] = [Number(query.get("offset")), Number(query.get("limit"))];
    const passages = f.passages.map(({ text, page }, i) => {
      const characters = [...text]; // as Python counts them: an emoji is one
      return { chunk_id: `${f.id}:${i}`, chunk_index: i, page_number: page, text: characters.slice(0, MOST_SENT).join(""), chars: characters.length };
    });
    return { doc_id: f.id, document_name: f.name, total: passages.length, offset, passages: passages.slice(offset, offset + limit) };
  }

  private vectors(query: URLSearchParams) {
    const id = query.get("document_ids")!;
    const [offset, limit] = [Number(query.get("offset")), Number(query.get("limit"))];
    const file = this.files.find((f) => f.id === id);
    const stored = file?.passages ?? [];
    const all = file?.wordsOnly ? [] : stored;
    const rows = all.slice(offset, offset + limit).map(({ text, page }, i) => (
      { chunk_id: `${id}:${offset + i}`, doc_id: id, document_name: id, chunk_index: offset + i, page_number: page, chars: text.length, preview: text.slice(0, 30) }));
    return {
      model: this.setup.embedding.model, dimension: DIM, normalized: true, total: all.length, left_out: stored.length - all.length, offset, count: rows.length,
      passages: rows, vectors_b64: packed(rows.map((r) => vectorOf(id, r.chunk_index))),
    };
  }
}
