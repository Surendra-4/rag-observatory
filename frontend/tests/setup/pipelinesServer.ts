import { DEFAULTS, STAGES } from "@/content/pipelines";
import type { CheckedPipeline, MakingPassages, Pipeline, SavedPipeline, SetOfPassages, SomeOfAPipeline, TriedPassage } from "@/lib/api/pipelines";
import type { DocumentSummary, RetrievalResult, SearchRequest } from "@/lib/api";
import { samePassages, same, withValue } from "@/lib/pipelines/pipeline";
import { json, standInForFetch, type Sent } from "../unit/studyServer";
import { SETUP } from "./filesServer";

/** The site's own pipeline with some settings changed. */
export const having = (values: Record<string, unknown>): Pipeline => Object.entries(values).reduce((p, [path, value]) => withValue(p, path, value), DEFAULTS);

const LIBRARY: SetOfPassages = { state: "library", made: 0, of: null, stale: 0 };
export const saved = (id: string, name: string, pipeline: Pipeline = DEFAULTS, more: Partial<SavedPipeline> = {}): SavedPipeline =>
  ({ id, name, in_use: false, rev: 1, updated_at: 1_766_600_000, pipeline, set: LIBRARY, ...more });

export const file = (doc_id: string, document_name: string, chunk_count = 3): DocumentSummary => ({ doc_id, document_name, source_path: `/tmp/rag_upload_ab12cd34/${document_name}`, chunk_count });

const found = (id: string, text: string): RetrievalResult => ({ chunk_id: id, doc_id: "doc_care", document_name: "Penguin care.md", chunk_index: Number(id.slice(1)), text, hybrid_score: 1, rrf_score: 1, metadata: {} }) as RetrievalResult;
/** What a search finds, best first. One through another pipeline than the site's finds the last of them first. */
const PASSAGES = [found("c0", "Penguins eat fish."), found("c1", "They swim well."), found("c2", "They need cold water.")];

const EVERYTHING = STAGES.flatMap(({ options, settings }) => [...options, ...settings.filter((one) => one.of_the_chat_model)].map(({ id }) => id)).filter((id) => id !== "vectors.any_other" && id !== "answer.helpful");
/** What a server does not offer whose chat model takes neither a temperature nor a length: most of those that are asked online. */
export const OF_THE_CHAT_MODEL = ["answer.temperature", "answer.max_tokens"];

type Answer = Response | object;

/** The server's side of pipelines, by the shapes of src/api/pipeline_schemas.py, for whoever is signed in. It takes the place of `fetch`. */
export class PipelinesServer {
  /** Every request, in the order they left. */
  readonly sent: Sent[];
  offered: string[] = EVERYTHING;
  site: Pipeline = DEFAULTS;
  most: number | null = 5;
  hosted = true;
  /** How many passages the person's files come to when they are cut otherwise. */
  passages = 100;
  problems: CheckedPipeline["problems"] = [];
  notes: CheckedPipeline["notes"] = [];
  /** What the next slices of making come to. Without any, all is made at once. */
  slices: Array<Partial<MakingPassages> & Pick<MakingPassages, "state">> = [];
  /** Of a file that is too long to be cut by meaning in one try: how many characters of it were. */
  beginning: number | null = null;
  budget: object = { calls: { left: 38, of: 100, resets_at: null }, yours: null, passages: { left: 1500, of: 1500, resets_at: null } };
  private instead = new Map<string, () => Answer | Promise<Answer>>();
  private n = 0;

  constructor(public files: DocumentSummary[] = [file("doc_care", "Penguin care.md")], public pipelines: SavedPipeline[] = []) {
    this.sent = standInForFetch((s) => {
      const request = `${s.method} ${s.path.replace("/api/v1", "")}`;
      return this.instead.get(request)?.() ?? this.answer(s, request);
    });
  }

  /** From now on this request ("POST /pipelines") is answered like this. */
  answerWith(request: string, answer: () => Answer | Promise<Answer>) { this.instead.set(request, answer); }
  refuse(request: string, message: string, status = 500, code = `http_${status}`, details: object | null = null) {
    this.answerWith(request, () => json({ code, message, details, request_id: "req-1" }, status));
  }
  recover() { this.instead.clear(); }

  /** The requests that left so far, by their method and the end of their address. */
  requests(request: string): Sent[] {
    return this.sent.filter((s) => `${s.method} ${s.path.replace("/api/v1", "")}` === request);
  }

  private answer(s: Sent, request: string): Answer {
    const body = s.body as Record<string, unknown>;
    if (request === "GET /documents") return { documents: this.files, total_documents: this.files.length, total_chunks: 0 };
    if (request === "GET /study/setup") return { ...SETUP, hosted: this.hosted };
    if (request === "GET /budget") return { ...this.budget };
    // The frame of every room keeps the conversations in step.
    if (request === "POST /conversations/sync") return { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false };
    if (request === "GET /pipelines") return { pipelines: structuredClone(this.pipelines), most: this.most, server: this.site, offered: this.offered };
    if (request === "POST /pipelines") return json({ entry: this.save(body as { name: string; pipeline: Pipeline }) }, 201);
    if (request === "POST /pipelines/check") {
      const own = !samePassages(body.pipeline as Pipeline, this.site);
      return { problems: this.problems, notes: this.notes, set: own ? "to_make" : "library", passages: this.passages, seconds: own ? 62 : 0, calls_a_question: [1, 2] };
    }
    if (request === "POST /pipelines/cut") return this.cut();
    if (request === "POST /search") return this.search(s.body as SearchRequest);
    if (request.startsWith("GET /documents/copies")) return { pairs: [[PASSAGES[0], PASSAGES[1]]], alike: [0.93], left_out: 0 };
    const [, id, make] = /^\w+ \/pipelines\/([^/]+)(\/make)?$/.exec(request) ?? [];
    const entry = this.pipelines.find((one) => one.id === id);
    if (!id) return json({ code: "http_404", message: "No such address." }, 404);
    if (!entry) return json({ code: "not_found", message: "There is no such pipeline." }, 404);
    if (make) return this.make(entry);
    if (s.method === "DELETE") {
      this.pipelines = this.pipelines.filter((one) => one !== entry);
      return { deleted: true };
    }
    return this.change(entry, body as { rev: number; name?: string; pipeline?: Pipeline; in_use?: boolean });
  }

  private setOf = (pipeline: Pipeline): SetOfPassages => (samePassages(pipeline, this.site) ? LIBRARY : { state: "to_make", made: 0, of: null, stale: 0 });

  private save({ name, pipeline }: { name: string; pipeline: Pipeline }): SavedPipeline {
    const entry = saved(`new_${++this.n}`, name, structuredClone(pipeline), { set: this.setOf(pipeline), updated_at: 1_766_700_000 + this.n });
    this.pipelines = [...this.pipelines, entry];
    return structuredClone(entry);
  }

  private change(entry: SavedPipeline, { rev, ...change }: { rev: number; name?: string; pipeline?: Pipeline; in_use?: boolean }): Answer {
    if (rev !== entry.rev) return json({ code: "changed_elsewhere", message: "This pipeline was changed elsewhere." }, 409);
    if (change.in_use) this.pipelines.forEach((one) => { one.in_use = false; });
    if (change.pipeline && !samePassages(change.pipeline, entry.pipeline)) entry.set = this.setOf(change.pipeline);
    Object.assign(entry, change, { rev: entry.rev + 1 });
    return { entry: structuredClone(entry) };
  }

  private make(entry: SavedPipeline): Answer {
    const slice = { made: this.passages, of: this.passages, wait_s: 0, why: null, ...(this.slices.shift() ?? { state: "ready" as const }) };
    entry.set = { state: slice.state === "ready" ? "ready" : "making", made: slice.made, of: slice.of, stale: 0 };
    return slice;
  }

  private cut(): object {
    const passage = (index: number, text: string, start: number): TriedPassage =>
      ({ index, text, chars: text.length, start, end: start + text.replace(/\s/g, "").length, page: null, headings: ["Care"], large: null });
    return { count: 3, passages: [passage(0, "Penguins eat fish.", 0), passage(1, "They swim well.", 16)], larges: [], text: "put_together", beginning: this.beginning };
  }

  private search({ draft }: SearchRequest): object {
    return { results: !draft || same(draft, this.site) ? PASSAGES : [PASSAGES[2], PASSAGES[0]] };
  }
}

/** The pipeline that a request carried. */
export const pipelineIn = ({ body }: Sent): Pipeline => (body as { pipeline?: SomeOfAPipeline }).pipeline as Pipeline;
