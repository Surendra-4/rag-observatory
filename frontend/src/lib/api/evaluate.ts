import { apiFetch } from "./client";
import type { Pipeline } from "./pipelines";

/*
 * Test questions of one's own, and measuring a pipeline on them. The shapes are those of src/evaluation/contracts.py and
 * src/api/pipeline_schemas.py on the server. Every metric, with what it needs, is in content/pipelines/options.json.
 * Like pipelines, all of it takes an account and is there only on a server with pipelines.
 */

// ---- A test set ------------------------------------------------------ //

/** Words of a file that answer a question: never a passage, which another cut would not have. */
export interface Mark {
  doc_id: string;
  quote: string;
  /** 3 answers it, 2 helps, 1 touches it. */
  degree?: 1 | 2 | 3;
  /** Where it stands in the file, in characters without white space. The server fills both in; null: it is no longer in the file. */
  start?: number | null;
  end?: number | null;
}

export interface TestQuestion {
  /** Made up here: letters, digits, "-" and "_". */
  id: string;
  question: string;
  /** The right answer, if there is one to compare with. */
  answer?: string | null;
  /** The right thing is to say that the files do not have it. */
  not_in_files?: boolean;
  marks: Mark[];
}

export interface TestSetEntry {
  id: string;
  name: string;
  /** How many. */
  questions: number;
  rev: number;
  /** Unix time. */
  updated_at: number;
}

export interface TestSet {
  entry: TestSetEntry;
  questions: TestQuestion[];
  request_id: string;
}

const setPath = (id: string) => `/api/v1/evaluate/test-sets/${encodeURIComponent(id)}`;
const runPath = (id: string) => `/api/v1/evaluate/runs/${encodeURIComponent(id)}`;

export function getTestSets(signal?: AbortSignal): Promise<{ test_sets: TestSetEntry[]; most: number; most_questions: number; request_id: string }> {
  return apiFetch("/api/v1/evaluate/test-sets", { signal });
}

export function getTestSet(id: string, signal?: AbortSignal): Promise<TestSet> {
  return apiFetch(setPath(id), { signal });
}

export function saveTestSet(body: { name: string; questions: TestQuestion[] }): Promise<TestSet> {
  return apiFetch("/api/v1/evaluate/test-sets", { method: "POST", body });
}

/** Refused with the code "changed_elsewhere" if `rev` is that of an old copy. Without `questions` only the name is changed. */
export function changeTestSet(id: string, body: { rev: number; name: string; questions?: TestQuestion[] }): Promise<TestSet> {
  return apiFetch(setPath(id), { method: "PUT", body });
}

export function deleteTestSet(id: string): Promise<{ deleted: boolean }> {
  return apiFetch(setPath(id), { method: "DELETE" });
}

/** Each line that cannot be taken is named with the reason. */
export function importQuestions(id: string, body: { form: "csv" | "jsonl"; text: string }): Promise<{ added: number; problems: Array<{ line: number; message: string }>; request_id: string }> {
  return apiFetch(`${setPath(id)}/import`, { method: "POST", body });
}

/** Up to five questions written by the chat model, to look through. They are not saved. One call to the chat model. */
export function suggestQuestions(id: string, docIds?: string[], signal?: AbortSignal): Promise<{ questions: TestQuestion[]; request_id: string }> {
  return apiFetch(`${setPath(id)}/suggest`, { method: "POST", body: docIds ? { doc_ids: docIds } : {}, signal });
}

/** Where quoted words stand in a file: nowhere, once or more often. */
export function findQuote(docId: string, quote: string, signal?: AbortSignal): Promise<{ places: Array<{ start: number; end: number; page: number | null }>; request_id: string }> {
  return apiFetch("/api/v1/evaluate/find", { method: "POST", body: { doc_id: docId, quote }, signal });
}

// ---- A run ----------------------------------------------------------- //

/** A passage, or what was sent in its place, as a place in a file. */
export interface Stretch {
  doc_id: string;
  /** -1: where it stands is not known. */
  start: number;
  end: number;
  chars: number;
  page?: number | null;
}

/** One statement of an answer, as the judge split it up. */
export interface Claim {
  text: string;
  /** The passages that support it, by their number in the prompt, from 1. */
  passages: number[];
  /** It is in the other answer too. */
  in_both: boolean;
  /** No passage supports it alone: those in `passages` do so together. */
  together: boolean;
  /** Of the answer that was given: the passages it cites for this statement, by their number in the prompt. */
  cites: number[];
}

export interface Verdict {
  claims: Claim[];
  right_claims: Claim[];
  useful: boolean[];
  fits: string[];
  fit: number | null;
  evasive: boolean;
  /** The answer says that the passages do not have it. */
  declines: boolean | null;
  names: string[];
  names_found: string[];
  model: string;
  /** The version of the judge's prompt. Another one is another scale. */
  prompt: string;
  day: string;
}

/** What became of one question. */
export interface QuestionResult {
  question_id: string;
  /** Everything the search ranked, best first. */
  found: Stretch[];
  /** In the order of the prompt. */
  sent: Stretch[];
  /** The marks, by their number from 0, that no passage of the whole set holds: the cut went through them. */
  cut_apart: number[];
  answer: string | null;
  declined: boolean | null;
  /** The numbers of passages the answer cites, from 1. */
  cited: number[];
  alike: number | null;
  verdict: Verdict | null;
  /** Milliseconds, by the name of the stage. */
  ms: Record<string, number>;
  read: number;
  wrote: number;
  usd: number | null;
  /** By the id of the metric. Null: it says nothing about this question, which is not the same as 0. */
  scores: Record<string, number | null>;
  /** Why it could not be done. It is in no average then. */
  problem: string | null;
  /** Why no answer was written though one was asked for, and why one was not judged though it should be. */
  no_answer: string | null;
  no_verdict: string | null;
  /** Why a metric has no value here, in a few words, by its id. */
  why_none: Record<string, string>;
}

export interface RunEntry {
  id: string;
  /** Unix time. */
  made_at: number;
  state: "waiting" | "going" | "done";
  done: number;
  of: number;
  test_set: string;
  test_set_name: string;
  /** Null: as the site does it. */
  pipeline_name: string | null;
  k: number;
  /** What was chosen, by the ids of the metrics. */
  metrics: string[];
  /** How many of the questions, from the first on, were to get an answer that is judged. */
  judged: number;
  averages: Record<string, number | null>;
  /** While it waits for the chat model: when it can go on (Unix time), and why it waits. */
  goes_on_at: number | null;
  why: string | null;
}

export interface WholeRun {
  entry: RunEntry;
  pipeline: Pipeline;
  /** As they were when the run was made. */
  questions: TestQuestion[];
  results: QuestionResult[];
  /** What stands at the places in the results now, by "doc_id:start:end". Null once the file is gone. */
  texts: Record<string, { text: string | null; document_name: string | null }>;
  /** Passages whose words are not in `texts`, because the answer would be too large. Reading the run again does not bring them. */
  texts_left_out: number;
  request_id: string;
}

export function getRuns(signal?: AbortSignal): Promise<{ runs: RunEntry[]; offered: string[]; request_id: string }> {
  return apiFetch("/api/v1/evaluate/runs", { signal });
}

export function getRun(id: string, signal?: AbortSignal): Promise<WholeRun> {
  return apiFetch(runPath(id), { signal });
}

export interface NewRun {
  test_set: string;
  /** Null: as the site does it. */
  pipeline: string | null;
  metrics: string[];
  k?: number;
  /** How many of the questions get an answer that is judged: 0 to 10. */
  judged?: number;
}

/** What a run will take. */
export interface RunCosts {
  searches: number;
  /** How many of the questions get an answer, and how many of these are judged: the first ones. */
  answers: number;
  judged: number;
  /** To the chat model, at most. */
  calls: number;
  /** About how long it works. Waiting for the calls of another day comes on top. */
  seconds: number;
  /** For measuring, of this account, now. Null: no limit, or none is needed. */
  calls_left: number | null;
  calls_a_day: number | null;
  /** On how many days it has work to do at least. Null: that cannot be told. */
  days: number | null;
  /** Where there are fewer calls than it can take: what is measured now and what later. */
  why: string | null;
  request_id: string;
}

/** What `startRun` would make, without making anything. */
export function checkRun(body: NewRun, signal?: AbortSignal): Promise<RunCosts> {
  return apiFetch("/api/v1/evaluate/runs/check", { method: "POST", body, signal });
}

/** Nothing is measured until `goOn`. */
export function startRun(body: NewRun): Promise<RunCosts & { id: string }> {
  return apiFetch("/api/v1/evaluate/runs", { method: "POST", body });
}

/** One slice of a run, of some seconds: `results` are those it added or went on with, whole. While `wait_s` is not 0, come back after it. */
export function goOn(id: string, signal?: AbortSignal): Promise<{ entry: RunEntry; results: QuestionResult[]; wait_s: number; why: string | null; request_id: string }> {
  return apiFetch(`${runPath(id)}/go`, { method: "POST", signal });
}

export function deleteRun(id: string): Promise<{ deleted: boolean }> {
  return apiFetch(runPath(id), { method: "DELETE" });
}

export interface ComparedMetric {
  id: string;
  a: number | null;
  b: number | null;
  /** b less a, over the questions that both have. */
  difference: number | null;
  /** The middle 95% of 10,000 draws of the questions. With 0 between the two there is no clear difference. */
  low: number | null;
  high: number | null;
  /** How many questions b did better, worse and the same. */
  better: number;
  worse: number;
  same: number;
}

/** Two runs on the same test set. */
export function compareRuns(a: string, b: string, signal?: AbortSignal): Promise<{ metrics: ComparedMetric[]; questions: number; warning: string | null; request_id: string }> {
  return apiFetch(`/api/v1/evaluate/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`, { signal });
}
