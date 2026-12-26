import { apiFetch } from "./client";

/*
 * Pipelines of one's own: a choice at every stage, from the text of a file to the answer. The shapes are those of
 * src/pipelines/spec.py and src/api/pipeline_schemas.py on the server. The range of each setting, every option and the
 * defaults are in content/pipelines/options.json, which needs no server.
 *
 * All of these take an account, and are there only on a server with pipelines (lib/serverSays.ts). What the server does not
 * have yet it refuses with the code "not_there_yet".
 */

// ---- What a pipeline is ---------------------------------------------- //

export interface Pipeline {
  version: 1;
  // The side of the files: a change makes the passages anew.
  cleaning: {
    tidy: boolean;
    /** Lines that stand on more than so many per cent of the pages are left out. */
    repeated_lines: number | null;
    column_names: boolean;
    hide: Array<"email" | "phone" | "card">;
  };
  cutting: {
    by: "length" | "sentences" | "breaks" | "headings" | "meaning";
    /** In characters, as the overlap. */
    size: number;
    overlap: number;
    deepest_heading: number;
    jump: number;
    /** Search small, send large. */
    large: { size: number; swap: "always" | "most" } | null;
  };
  vectors: { model: string; in_front: Array<"name" | "heading"> };
  // The side of the question: a change works at once.
  copies: { exact: boolean; near: number | null };
  question: {
    follow_up_turns: number;
    clean_up: boolean;
    abbreviations: Record<string, string>;
    wordings: number;
    imagined: number;
    wider: boolean;
    parts: number;
    route: "off" | "rules" | "model";
  };
  searching: {
    by: "both" | "words" | "meaning";
    shortlist: number;
    merge: "place" | "score";
    constant: number;
    meaning_weight: number;
    scale: "range" | "spread";
    k1: number;
    b: number;
    /** Which passages are searched at all. */
    only: { documents: string[]; kinds: string[]; labels: string[]; added_after: number | null; names_year: number | null };
  };
  second_reading: { by: "off" | "reader" | "small_reader" | "chat_model"; reads: number };
  sent: {
    count: number;
    /** In place of `count`. */
    characters: number | null;
    nothing_below: number | null;
    variety: number | null;
    variety_among: number;
    neighbours: number;
    order: "best_first" | "both_ends" | "as_in_the_file";
  };
  answer: { strict: boolean; say_where_from: boolean; add: string; temperature: number; max_tokens: number };
  steps: {
    mode: "straight" | "files_first" | "names" | "look_again" | "step_by_step" | "model_decides";
    files: number;
    hops: number;
    /** 0 to 1. How near the nearest passage has to be to the question for a search to count as good. */
    good_enough: number;
    rounds: number;
  };
}

type Part<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: Part<T[K]> } : T;
/** Some of a pipeline: the server takes what is missing for the default. */
export type SomeOfAPipeline = Part<Pipeline>;

/** How it stands with the passages it searches. */
export interface SetOfPassages {
  /** "library": it searches the passages that every question does, and needs none of its own. */
  state: "library" | "ready" | "making" | "to_make";
  made: number;
  /** How many it will be, as far as that is known. */
  of: number | null;
  /** Files that were added or changed since, and are not searched yet. */
  stale: number;
}

export interface SavedPipeline {
  id: string;
  name: string;
  in_use: boolean;
  /** Goes up with every change. */
  rev: number;
  /** Unix time. */
  updated_at: number;
  pipeline: Pipeline;
  set: SetOfPassages;
}

export interface PipelinesResponse {
  pipelines: SavedPipeline[];
  /** How many an account may have. Null: no limit. */
  most: number | null;
  /** As the site does it. Its settings may lie outside the range a person can choose in. */
  server: Pipeline;
  /** The options that this server has now, by their ids in options.json, and those settings marked `of_the_chat_model` there that its chat model takes. */
  offered: string[];
  request_id: string;
}

export function getPipelines(signal?: AbortSignal): Promise<PipelinesResponse> {
  return apiFetch("/api/v1/pipelines", { signal });
}

/** Also takes what an exported file holds, as it is. */
export async function savePipeline(body: { name: string; pipeline: SomeOfAPipeline; format?: string; version?: number }): Promise<SavedPipeline> {
  return (await apiFetch<{ entry: SavedPipeline }>("/api/v1/pipelines", { method: "POST", body })).entry;
}

/** Refused with the code "changed_elsewhere" if `rev` is that of an old copy. */
export async function changePipeline(id: string, body: { rev: number; name?: string; pipeline?: SomeOfAPipeline; in_use?: boolean }): Promise<SavedPipeline> {
  return (await apiFetch<{ entry: SavedPipeline }>(pathOf(id), { method: "PUT", body })).entry;
}

export function deletePipeline(id: string): Promise<{ deleted: boolean }> {
  return apiFetch(pathOf(id), { method: "DELETE" });
}

const pathOf = (id: string) => `/api/v1/pipelines/${encodeURIComponent(id)}`;

// ---- Before it is used ----------------------------------------------- //

export interface CheckedPipeline {
  /** `field` is the path of a setting: "cutting.size". */
  problems: Array<{ field: string; message: string }>;
  /** What is worth knowing of a setting. None keeps the pipeline from being used. */
  notes: Array<{ field: string; message: string }>;
  set: "library" | "ready" | "to_make";
  /** How many passages it cuts this account's files into. */
  passages: number;
  /** About how long making them takes. */
  seconds: number;
  /** To the chat model, the answer included: at least, and at most. */
  calls_a_question: [number, number];
  request_id: string;
}

export function checkPipeline(pipeline: SomeOfAPipeline, signal?: AbortSignal): Promise<CheckedPipeline> {
  return apiFetch("/api/v1/pipelines/check", { method: "POST", body: { pipeline }, signal });
}

export interface MakingPassages {
  /** "making": ask again at once. "wait": after `wait_s`. "no_room": not without a change. */
  state: "making" | "ready" | "wait" | "no_room";
  made: number;
  of: number;
  wait_s: number;
  /** Why it does not go on now, for a person. */
  why: string | null;
  request_id: string;
}

/** One slice of making its passages, of some seconds. A tab that closes loses nothing: the next call goes on. */
export function makePassages(id: string, signal?: AbortSignal): Promise<MakingPassages> {
  return apiFetch(`${pathOf(id)}/make`, { method: "POST", signal });
}

export interface TriedPassage {
  index: number;
  text: string;
  chars: number;
  /** Where it stands in the file, in characters without white space. */
  start: number;
  end: number;
  page: number | null;
  headings: string[];
  /** Which of `larges` it was cut from. */
  large: number | null;
}

export interface TriedCut {
  /** In all. The list may stop earlier. */
  count: number;
  passages: TriedPassage[];
  larges: TriedPassage[];
  /** Of a file. "put_together": from its passages, since it was added before the site kept its text, so headings may be missed. */
  text: "read" | "put_together" | null;
  /** Of a file that is too long to be cut by meaning in one try: how many characters of its beginning were cut. `count` is then of these. */
  beginning: number | null;
  request_id: string;
}

/**
 * How a text, or one of the person's own files, would be cut. Nothing is stored. `model` is that of the pipeline (`vectors.model`):
 * a cut by meaning goes by its vectors, and without it by those of the server's own.
 */
export function tryCut(
  body: ({ text: string } | { doc_id: string }) & {
    cleaning?: SomeOfAPipeline["cleaning"];
    cutting?: SomeOfAPipeline["cutting"];
    model?: string;
  },
  signal?: AbortSignal,
): Promise<TriedCut> {
  return apiFetch("/api/v1/pipelines/cut", { method: "POST", body, signal });
}

// ---- The same twice, and taking it elsewhere ------------------------- //

export interface CopiedPassage {
  chunk_id: string;
  doc_id: string;
  document_name: string | null;
  text: string;
}

export interface CopiesResponse {
  /** The most alike first. */
  pairs: Array<[CopiedPassage, CopiedPassage]>;
  /** How alike the two of each pair are, from 0 to 1, in the same order. */
  alike: number[];
  left_out: number;
  request_id: string;
}

/** Passages of the person's files that are the same, or nearly: alike from so many per cent on. */
export function getCopies(alike = 90, signal?: AbortSignal): Promise<CopiesResponse> {
  return apiFetch(`/api/v1/documents/copies?alike=${alike}`, { signal });
}

export interface ExportedPipeline {
  /** Null, like `text`, when something in it was typed by a person and the request did not say what to do with it: `typed` lists it. */
  file_name: string | null;
  text: string | null;
  typed: Array<{ setting: string; value: unknown }>;
  request_id: string;
}

export function exportPipeline(id: string, as: "file" | "langchain" | "llamaindex", typed?: "with" | "without"): Promise<ExportedPipeline> {
  return apiFetch(`${pathOf(id)}/export?as=${as}${typed ? `&typed=${typed}` : ""}`);
}
