/**
 * TypeScript types mirroring the Pydantic schemas in src/api/schemas.py.
 *
 * These are the only contract that binds frontend to backend. Keep them
 * tight — if a field disappears here the compiler tells you exactly which
 * components break.
 */

import type { SomeOfAPipeline } from "./pipelines";
import type { SearchSteps, StepsSseEvent } from "./steps";

// ---- Status ----------------------------------------------------------- //

export interface StatusResponse {
  app_name: string;
  app_version: string;
  vector_store_backend: string;
  embedder_model: string;
  embedder_dimension: number;
  embedder_device?: string | null;
  reranker_enabled: boolean;
  reranker_model?: string | null;
  expansion_enabled: boolean;
  expansion_strategies?: string[];
  cache_backend: string;
  documents_ingested: number;
  chunks_indexed: number;
  corpus_fingerprint?: string | null;
  rrf_k?: number;
  candidates_per_modality?: number;
  active_index_name?: string | null;
  /** Serverless backend: no named indexes, background jobs or local models. */
  hosted?: boolean;
  /** The largest file the add-files form may send. */
  max_upload_bytes?: number | null;
  /** Bytes in each part when a file is sent a few megabytes at a time. */
  upload_part_bytes?: number | null;
  /** Why the stored files could not be opened at startup (admins only); null when they were. */
  library_problem?: string | null;
  /** How many of the passages a hosted server keeps in its database are encrypted (admins only). */
  passages_encrypted?: "all" | "some" | "none" | null;
  /** Whether each file is read in a process of its own (admins only): "together" where none can be started, "off" by choice. */
  files_read?: "apart" | "together" | "off" | null;
  uptime_s: number;
  request_id: string;
}

// ---- Retrieval ------------------------------------------------------- //

export interface RetrievalResult {
  text: string;
  /** How long the whole passage is; `text` can be only its beginning. A conversation saved before this was sent lacks it. */
  chars?: number | null;
  chunk_id?: string | null;
  doc_id?: string | null;
  document_name?: string | null;
  source_path?: string | null;
  page_number?: number | null;
  chunk_index?: number | null;
  hybrid_score: number;
  rrf_score: number;
  vector_rank?: number | null;
  bm25_rank?: number | null;
  rerank_score?: number | null;
  /** Its first word is only the end of one: the file was cut by an earlier version of the server, and not added again since. */
  begins_mid_word?: boolean;
  metadata: Record<string, unknown>;
  /** Of a saved answer: its file was cut anew since, and `text` is what stands at that place in the file now. */
  cut_since?: boolean;
}

/** A turn of a conversation as the server keeps it. Only the last one of a conversation has its passages. */
export interface KeptTurn {
  id: string;
  question: string;
  mode: "answer" | "passages";
  answer: string;
  state: "done" | "failed";
  error?: string | null;
  cut_short?: "room" | "stopped" | null;
  search_query?: string | null;
  /** The pipeline it was asked through, by the name it had then. Not there: as the site does it. */
  pipeline?: { id: string; name: string };
  /** A passage whose file is gone keeps its place, with an empty `text`. */
  sources: RetrievalResult[];
}

export interface KeptConversation {
  id: string;
  /** Goes up with every change. */
  rev: number;
  /** When it was last asked in, in milliseconds. */
  at: number;
  look_in: { id: string; name: string | null } | null;
  turns: KeptTurn[];
}

/** A turn on its way to the server, which looks the words of its passages up itself. */
export interface SentTurn extends Omit<KeptTurn, "sources"> {
  sources: Array<Pick<RetrievalResult, "chunk_id" | "doc_id" | "hybrid_score" | "rrf_score" | "vector_rank" | "bm25_rank" | "rerank_score">>;
  /** The next turn here that the server has already. */
  before: string | null;
}

export type SentConversation = Omit<KeptConversation, "rev" | "turns"> & { turns: SentTurn[] };

export interface ConversationSyncRequest {
  /** The version of each conversation this browser has from the server. */
  have: Record<string, number>;
  /** What the server does not have yet. */
  changed: SentConversation[];
}

export interface ConversationSyncResponse {
  /** New to this browser, or changed since the version it has. */
  conversations: KeptConversation[];
  /** Handed in, and with that this browser has all of it: its version now. */
  saved: Record<string, number>;
  /** Deleted, on whichever device. */
  deleted: string[];
  /** No longer kept, to make room for more recent ones. */
  dropped: string[];
  /** Some could not be opened on the server, so they are missing here. */
  unreadable: boolean;
  /** There is more than fits in one answer: ask again. */
  more: boolean;
  request_id: string;
}

export interface SearchRequest {
  query: string;
  k?: number;
  return_trace?: boolean;
  /** Say how it was done as well: the answer's `steps`. */
  return_steps?: boolean;
  /** Only search these documents. */
  document_ids?: string[];
  /** Search through a pipeline of this account, by its id. Without it: as the site does it. Only on a server with pipelines. */
  pipeline?: string;
  /** The same with one that is not saved, to try a change. It counts, if both are sent. */
  draft?: SomeOfAPipeline;
}

export interface SearchResponse {
  results: RetrievalResult[];
  trace?: Record<string, unknown> | null;
  steps?: SearchSteps;
  /** Through a pipeline only. */
  spent?: Spent;
  request_id: string;
}

// ---- Ingestion ------------------------------------------------------- //

export interface IngestionFailure {
  path: string;
  reason: string;
}

/** One whose text the library had already, so that nothing was stored of it, with the file that holds it. */
export interface AlreadyHere {
  path: string;
  doc_id: string;
  document_name?: string | null;
}

export interface IngestionResponse {
  successes: string[];
  /** Not added, each with the reason: it could not be read, or there was no room for it. */
  failures: IngestionFailure[];
  /** Of the files in `failures`, what the program that read them said. The admin only. */
  technical?: IngestionFailure[];
  /** Of the files in `successes`, those that nothing new was stored of. */
  already_here?: AlreadyHere[];
  /** Of the files in `successes`, those that could not be read whole, each with what is missing. */
  incomplete?: IngestionFailure[];
  /** Passages stored by this request: 0 when nothing changed. */
  chunks: number;
  /** Stored passages that those took the place of: a file that was there already is cut differently now. With `reset`, everything that was there. */
  chunks_replaced?: number;
  /** With `reset`: how many places on the server may still hold some of what was there before. 0 when all of it is gone. */
  not_cleaned?: number;
  documents_ingested: number;
  corpus_fingerprint?: string | null;
  /**
   * With `replaces`: the file took the place of the document `doc_id`, and is `by` now (the same, if its text did not change). `kept`
   * of its passages stood in the old one word for word. Not there if the old one kept its place.
   */
  replaced?: { doc_id: string; by: string; kept: number };
  request_id: string;
}

/** A file too big for one request, sent in parts numbered from 0. */
export interface UploadCreatedResponse {
  upload_id: string;
  /** Bytes in every part but the last. */
  part_size: number;
  /** How many parts to send. */
  parts: number;
  request_id: string;
}

export interface UploadPartResponse {
  received: number;
  request_id: string;
}

export interface UploadCancelledResponse {
  cancelled: boolean;
  request_id: string;
}

export interface IngestTextRequest {
  documents: string[];
  metadatas?: Array<Record<string, unknown>> | null;
  reset?: boolean;
  /** Let everyone search these. Only where nobody signs in: a server with accounts refuses it (403). */
  share?: boolean;
}

// ---- Ask (blocking + streaming) -------------------------------------- //

/** One earlier question and its answer, sent along with a follow-up. */
export interface ConversationTurn {
  question: string;
  /** Empty when none was written: stopped at once, failed, or "Passages only". */
  answer: string;
}

export interface AskRequest {
  query: string;
  k_docs?: number;
  return_sources?: boolean;
  /** Only search these documents. */
  document_ids?: string[];
  /** Ask through a pipeline of this account, by its id. Without it: as the site does it. Without `k_docs` it says itself how many passages are sent. */
  pipeline?: string;
  /** Earlier turns, oldest first, when this is a follow-up. */
  history?: ConversationTurn[];
  /** Say how it was made as well: `steps` events. */
  return_steps?: boolean;
}

export interface AskMetrics {
  retrieval_time_ms: number;
  generation_time_ms: number;
  total_time_ms: number;
  num_context_docs: number;
}

/** What an answer took. */
export interface Spent {
  /** Every call to the chat model, and what it was for: "answer", "follow_up", "question", "rereading" or "steps". */
  calls: Array<{ for: string; model: string | null; read: number; wrote: number }>;
  /** Tokens, of all calls together. */
  read: number;
  wrote: number;
  /** Null where the price of a model is not known. */
  cost: { usd: number; prices_of: string } | null;
  /** Rounded up to the next 50 ms for a member, as all times. */
  stages: Array<{ stage: string; ms: number }>;
  /** Questions this account has left today. Null: no limit. */
  left_today: number | null;
  /** Calls that a mode stopped waiting for. They count, but what they take is in none of these numbers. */
  under_way: number;
}

// SSE event payloads from /api/v1/ask?stream=true
export interface SourcesSseEvent {
  type: "sources";
  request_id: string;
  /** What was searched for: the question, or a follow-up restated on its own. */
  search_query?: string;
  /** The answer cites these by position: "[1]" is the first. */
  sources: RetrievalResult[];
}
/** It is not this question's turn at the chat model yet. After it the words come, or another one of these. */
export interface WaitingSseEvent {
  type: "waiting";
  request_id: string;
  for: "answer";
  wait_s: number;
}
export interface TokenSseEvent {
  type: "token";
  token: string;
}
export interface DoneSseEvent {
  type: "done";
  request_id: string;
  answer: string;
  /** The model ran out of room, so the answer stops early. */
  cut_short?: boolean;
  metrics: AskMetrics;
  /** On a server with pipelines. */
  spent?: Spent;
}
export interface ErrorSseEvent {
  type: "error";
  message: string;
  /**
   * "not_now": no call to the chat model is left for the moment. `details.retry_after_s` says when to come back. "not_made": the
   * pipeline's passages are not made yet. "cannot_be_used": `details.field` names the setting. "not_found": there is no such pipeline.
   */
  code?: string;
  details?: Record<string, unknown> | null;
  request_id?: string;
}
export type AskSseEvent = SourcesSseEvent | StepsSseEvent | WaitingSseEvent | TokenSseEvent | DoneSseEvent | ErrorSseEvent;

// ---- Cache ----------------------------------------------------------- //

export interface CacheStatsResponse {
  backend: string;
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  errors: number;
  hit_ratio: number;
  request_id: string;
}

// ---- Documents ------------------------------------------------------- //

export interface DocumentSummary {
  doc_id: string;
  document_name?: string | null;
  source_path?: string | null;
  chunk_count: number;
  /** Everyone can search it: only where nobody signs in. Where people do, every file is one account's, and this is false. */
  shared?: boolean;
  can_delete?: boolean;
  /** Unix seconds, when known. */
  added_at?: number | null;
  /** Another embedding model made its vectors: a search finds it by its words only, unless it goes through a named index. */
  words_only?: boolean;
}

export interface DocumentsResponse {
  documents: DocumentSummary[];
  total_documents: number;
  total_chunks: number;
  request_id: string;
}

// ---- Metrics --------------------------------------------------------- //

export interface HistogramSnapshot {
  count: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  min: number | null;
  max: number | null;
  mean: number | null;
}

export interface LabeledCounterEntry {
  value: number;
  [label: string]: number | string;
}

export interface LabeledHistogramEntry {
  stats: HistogramSnapshot;
  [label: string]: HistogramSnapshot | string;
}

export interface MetricsSnapshot {
  uptime_s: number;
  counters: Record<string, number>;
  gauges: Record<string, number>;
  labeled_counters: Record<string, LabeledCounterEntry[]>;
  histograms: Record<string, HistogramSnapshot>;
  labeled_histograms: Record<string, LabeledHistogramEntry[]>;
  ring_buffer_sizes: Record<string, number>;
  request_id: string;
}

/** A number with fewer than three accounts behind it, none included, is not sent: null stands in its place. */
type FromThree = number | null;

/** How the site was used, day by day, added up over all accounts. Every `counts` has one number for each of `days`. */
export interface UsageReport {
  /** Whether this server counts at all. */
  on: boolean;
  /** "2026-12-01", in UTC, the oldest first and today last. */
  days: string[];
  /** How many accounts did anything that day. */
  active: FromThree[];
  /** How often each thing was done, by its name in lib/usageWords. */
  features: Array<{ name: string; counts: FromThree[] }>;
  /** How many accounts did each of these at least once in these days. */
  path: { signed_up: FromThree; added_a_file: FromThree; asked: FromThree; built_an_index: FromThree };
  /** How often visitors who are not signed in opened each public page. There is no account behind these. */
  public: Array<{ page: string; counts: number[] }>;
  /** How many accounts have turned counting off. They are in none of the other numbers. */
  not_counted: FromThree;
}

/** One kind of failure at one place in the code (src/failures.py). From `route` on it is as it was the last time. */
export interface SiteError {
  /** The class of the error, or the site's own word for it. */
  kind: string;
  /** What that means, where it is known. */
  said: string | null;
  /** The module and the line. Of a page that broke: which one, and its kind of error. */
  place: string;
  times: number;
  /** On how many days. */
  days: number;
  /** Seconds since 1970. */
  first_at: number;
  last_at: number;
  /** As the code names it, or the job or the page it was. */
  route: string;
  method: string | null;
  /** Null where an answer had begun already, a job ended or a page broke. */
  status: number | null;
  request_id: string | null;
  version: string | null;
}

export interface SiteErrors {
  /** How many days this goes back, today included. */
  days: number;
  /** Whether the first of a kind on a day is mailed to whoever runs the site. */
  mails: boolean;
  /** The latest first. */
  errors: SiteError[];
}

// ---- the admin's page ---------------------------------------- //

/**
 * A number of GET /api/v1/admin/overview. Null where the server cannot work it out, which the page says as "not known".
 * The admin's own account is in the numbers of accounts and in no number of what was done.
 */
type Known = number | null;

/** How an account signs in. */
export type SignInWay = "password" | "google" | "github";

/** One day, in UTC. A day without anything has zeros. */
export interface AdminDay {
  /** "2026-12-01". */
  day: string;
  new_accounts: Known;
  active_accounts: Known;
  questions: Known;
  searches: Known;
  files_added: Known;
  page_opens: Known;
  visitor_reads: Known;
  chat_calls: Known;
  chat_tokens: Known;
  errors: Known;
}

export interface AdminOverview {
  request_id: string;
  as_of: string;
  days: number;
  accounts: {
    total: Known;
    new: { today: Known; week: Known; month: Known };
    /** `now` is the last 15 minutes, `week` 7 days and `month` 30, today included. */
    active: { now: Known; today: Known; week: Known; month: Known };
    counted: Known;
    not_counted: Known;
    confirmed: Known;
    by_sign_in: Record<SignInWay, Known> | null;
    with_files: Known;
    who_asked: Known;
  };
  /** Exactly `days` of them, the oldest first, the last one today. */
  by_day: AdminDay[];
  /** 24 numbers: hour 0 to 23 in UTC. */
  by_hour: number[] | null;
  /** Page opens by signed-in accounts, the most first. */
  pages: Array<{ page: string; opens: Known; accounts: Known }> | null;
  /** Reads by people who are not signed in, the most first. */
  visitor_pages: Array<{ page: string; reads: Known }> | null;
  /** Everything counted but page opens, the most first. */
  features: Array<{ name: string; times: Known; accounts: Known }> | null;
  library: {
    files: Known;
    passages: Known;
    conversations: Known;
    /** These three are null where the server has no pipelines. */
    pipelines: Known;
    test_sets: Known;
    test_runs: Known;
  };
  /** Null where calls to the chat model are not counted. */
  chat: {
    today: { calls: Known; tokens: Known; /** Null where no budget is set. */ calls_allowed: Known; tokens_allowed: Known };
    month: { calls: Known; tokens: Known };
  } | null;
  errors: { day: Known; week: Known };
  /** Null unless the database is PostgreSQL. */
  database: { bytes: Known };
}

export type AdminSort = "joined" | "last_active" | "name" | "email" | "questions" | "files";

/** One account as the admin sees it. Where counting is off (`counted` false), everything about what it did is null. */
export interface AdminAccount {
  id: string;
  name: string | null;
  email: string;
  joined: string | null;
  sign_in: SignInWay;
  confirmed: boolean;
  is_admin: boolean;
  counted: boolean;
  last_active: string | null;
  questions: number | null;
  searches: number | null;
  files: number | null;
}

export interface AdminAccounts {
  request_id: string;
  as_of: string;
  total: number;
  /** Those that the search leaves. */
  matching: number;
  offset: number;
  limit: number;
  accounts: AdminAccount[];
}

export interface RecentTracesResponse {
  /** Oldest first. */
  traces: Array<Record<string, unknown>>;
  limit: number;
  /** How many of the oldest did not fit in one answer. */
  left_out?: number;
  request_id: string;
}

// ---- providers & models ------------------------------------ //

export interface ProviderCapabilities {
  name: string;
  label: string;
  location: "offline" | "online";
  requires_api_key: boolean;
  supports_chat: boolean;
  supports_streaming: boolean;
  supports_model_listing: boolean;
  supports_install: boolean;
  supports_embeddings: boolean;
  base_url_configurable: boolean;
  default_base_url?: string | null;
  docs_url?: string | null;
  notes: string;
  key_configured: boolean;
  key_hint?: string | null;
  /** A key is saved, but it does not open: it has to be entered again. */
  key_unreadable?: boolean;
}

export interface ProviderModel {
  id: string;
  kind: "chat" | "embedding" | "reranker";
  label?: string | null;
  context_window?: number | null;
  supports_streaming: boolean;
  supports_tools: boolean;
  multilingual: boolean;
  installed?: boolean | null;
  size_bytes?: number | null;
  parameter_size?: string | null;
  quantization?: string | null;
  ram_estimate_bytes?: number | null;
  pricing?: Record<string, unknown> | null;
  description?: string | null;
}

export interface ProvidersResponse {
  providers: ProviderCapabilities[];
  /** Why the saved keys could not be read, if they could not. Every `key_configured` is false then, and that means "not known". */
  problem?: string | null;
  request_id: string;
}

export interface ModelListResponse {
  provider: string;
  models: ProviderModel[];
  /** Why these are not what the provider itself lists, if they are not. */
  problem?: string | null;
  request_id: string;
}

export interface ApiKeyStatusResponse {
  provider: string;
  configured: boolean;
  hint?: string | null;
  /** A key is saved, but it does not open: it has to be entered again. */
  unreadable?: boolean;
  request_id: string;
}

export interface ConnectionValidationResponse {
  provider: string;
  ok: boolean;
  message: string;
  models_available?: number | null;
  latency_ms?: number | null;
  request_id: string;
}

/** The model that answers now. */
export interface ActiveModelResponse {
  /** Why that is not the one chosen in Settings, if it is not. */
  problem?: string | null;
  /** Why it cannot write an answer now, and what to do about it, as far as the server knows. */
  cannot_answer?: string | null;
  provider: string;
  model: string;
  base_url?: string | null;
  location?: string | null;
  /** It is set in the server's environment: the server refuses to change it, or any provider's key. */
  fixed?: boolean;
  request_id: string;
}

// ---- runtime config ---------------------------------------- //

export interface RuntimeConfigResponse {
  version: number;
  live: Record<string, unknown>;
  /** Why some of what was saved is not in use, if it is not. */
  problem?: string | null;
  request_id: string;
}

// ---- indexes & recipes ------------------------------------- //

export interface RecipeParam {
  name: string;
  label: string;
  kind: string;
  default: number;
  minimum: number;
  maximum: number;
  description: string;
  /** "hnsw", "ivf", "pq", "opq", or "refine": that is `k_factor`, how many candidates the codes hand to the full vectors for each result. */
  group: string;
}

export interface RecipeSpec {
  id: string;
  label: string;
  mode: "basic" | "advanced";
  requires_training: boolean;
  description: string;
  params: RecipeParam[];
  latency_class: string;
  training_cost: string;
  /** Why this server cannot build it, in words for the person choosing. Empty when it can. */
  unavailable: string;
}

export interface RecipeEstimate {
  memory_bytes: number;
  bytes_per_vector: number;
  training_cost: string;
  latency_class: string;
  needs_training: boolean;
  min_training_points?: number | null;
}

export interface RecipeValidation {
  ok: boolean;
  recipe: string;
  factory_string: string;
  resolved_params: Record<string, number>;
  errors: Array<{ field: string; message: string }>;
  warnings: string[];
  estimate?: RecipeEstimate | null;
}

export interface IndexProfile {
  name: string;
  backend: string;
  index_type: string;
  embedding_model: string;
  embedding_provider: string;
  vector_dimension: number;
  build_params: Record<string, number>;
  search_params: Record<string, number>;
  corpus_fingerprint?: string | null;
  chunk_size: number;
  chunk_overlap: number;
  normalize: boolean;
  num_vectors: number;
  metrics: Record<string, unknown>;
  created_at: number;
  description: string;
}

export interface IndexListResponse {
  indexes: IndexProfile[];
  /** Why indexes built earlier are missing here, if any are. */
  problem?: string | null;
  active?: string | null;
  request_id: string;
}

export interface CompatibilityIssue {
  field: string;
  severity: "blocking" | "rebuild";
  message: string;
  index_value?: unknown;
  target_value?: unknown;
}

export interface CompatibilityReport {
  index_name: string;
  compatible: boolean;
  action: "reuse" | "rebuild" | "create_new";
  message: string;
  issues: CompatibilityIssue[];
}

// ---- jobs --------------------------------------------------- //

export interface JobAcceptedResponse {
  job_id: string;
  type: string;
  status: string;
  request_id: string;
}

export interface BenchmarkResultRow {
  index_name: string;
  recipe: string;
  factory_string: string;
  k: number;
  num_vectors: number;
  dimension: number;
  recall_at_k: number;
  mrr: number;
  ndcg_at_k: number;
  latency_ms_mean: number;
  latency_ms_p50: number;
  latency_ms_p95: number;
  queries_per_sec: number;
  build_seconds: number;
  ingest_vectors_per_sec: number;
  index_size_bytes: number;
  estimated_memory_bytes: number;
  timestamp: number;
}

// ---- auth + per-user stats --------------------------------- //

export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  avatar_url?: string | null;
  provider: string;
  email_verified: boolean;
  /** False when the account signs in only with Google or GitHub. */
  has_password?: boolean;
  /** May change settings, replace the index, and see how every search ran (the words only of their own). */
  is_admin: boolean;
  /** False for the admin of a server people sign in to: someone else would become the admin. */
  can_delete?: boolean;
  created_at?: string | null;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: AuthUser;
  request_id: string;
}

/** Signing up where addresses are confirmed: a code is on its way, and there is no account until it is typed. */
export interface CodeSent {
  signup_id: string;
  email: string;
  /** Seconds the code works for. */
  expires_in: number;
  request_id: string;
}

export interface AuthProvidersInfo {
  password: boolean;
  google: boolean;
  github: boolean;
  auth_required: boolean;
  /** False where a forgotten password cannot be reset by email. */
  password_reset?: boolean;
  /** True where signing up with an address takes a code sent to it. */
  confirm_email?: boolean;
  /** Whether this server counts how the site is used. One that does not say so does not. */
  usage_counted?: boolean;
  /** There, and true, only where the server has pipelines: see lib/serverSays.ts. */
  pipelines?: boolean;
  /** There, and true, only where the server mails new findings: the form, the switch and the pages show only then. */
  newsletter?: boolean;
  request_id: string;
}

// ---- New findings by mail --------------------------------------------- //

/** Where an account's own address stands: not asked, asked and waiting for the press in the mail, or confirmed. */
export type MailState = "none" | "pending" | "confirmed";

/** One finding on the admin's page: whether its mail was started, and what became of the mail to each person. No address. */
export interface AdminIssue {
  slug: string;
  title: string;
  date: string;
  state: "not_sent" | "sending" | "sent";
  total: number;
  waiting: number;
  sent: number;
  failed: number;
  /** Claimed by a batch that never finished: nobody knows whether that mail left. */
  not_known: number;
  started_at: string | null;
}

export interface AdminNewsletter {
  request_id: string;
  as_of: string;
  people: { confirmed: number; pending: number; stopped: number };
  /** Mails about findings, test mails included, sent today and allowed a day. */
  today: { sent: number; allowed: number };
  issues: AdminIssue[];
}

/** A finding's line after one batch. */
export type IssueBatch = AdminIssue & { done: boolean; day_used_up: boolean };

export interface UserStats {
  searches: number;
  asks: number;
  retrievals: number;
  documents_ingested: number;
  chunks_ingested: number;
  cache_hits: number;
  tokens_generated: number;
  last_active_at?: string | null;
  reset_at?: string | null;
}
