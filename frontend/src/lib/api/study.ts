import { apiFetch } from "./client";

export interface CutSizes {
  /** About how many characters a passage has. It is cut between sentences, so one long sentence can make it longer. */
  chunk_size: number;
  /** How many characters a passage repeats from the end of the one before. It can be a few fewer: the repeated text begins with a whole word. */
  overlap: number;
}

// ---- One file -------------------------------------------------------- //

/** What became of one file, in numbers. */
export interface DocumentInNumbers {
  doc_id: string;
  document_name: string | null;
  visibility: "private" | "shared";
  /** Unix time, when known. */
  added_at: number | null;
  /** What read it, such as "pdf". Null for text that was typed or pasted in. */
  format: string | null;
  /** Pages with text in them (sheets of a workbook, tables of a database). Null where the format has none. */
  pages: number | null;
  passages: number;
  /** Of all passages together, so what they repeat of each other counts twice. */
  characters: number;
  /** In characters, as is `longest_passage`. */
  shortest_passage: number;
  longest_passage: number;
  /** Another embedding model made its vectors: a search finds it by its words only, unless it goes through a named index. */
  words_only?: boolean;
  /** The sizes this server uses now. `note` says that the file may have been cut with others. */
  cut: CutSizes & { note: string };
}

export interface DocumentPassage {
  chunk_id: string;
  /** Its place in the file, from 0. */
  chunk_index: number;
  page_number: number | null;
  /** At most its first 20,000 characters. */
  text: string;
  /** How long it is in full, which tells whether `text` was cut. */
  chars: number;
}

export interface DocumentPassagesPage {
  doc_id: string;
  document_name: string | null;
  /** Passages in all, over every page. */
  total: number;
  offset: number;
  /** Can be fewer than asked for, if they are very long: the next page starts at `offset` plus how many these are. */
  passages: DocumentPassage[];
}

const documentPath = (docId: string) => `/api/v1/documents/${encodeURIComponent(docId)}`;

export function getDocument(docId: string, signal?: AbortSignal): Promise<DocumentInNumbers> {
  return apiFetch(documentPath(docId), { signal });
}

/** One page of a file's passages, in order. At most 200 at a time. */
export function getDocumentPassages(
  docId: string,
  { offset = 0, limit = 50 }: { offset?: number; limit?: number } = {},
  signal?: AbortSignal
): Promise<DocumentPassagesPage> {
  return apiFetch(`${documentPath(docId)}/passages?offset=${offset}&limit=${limit}`, { signal });
}

// ---- Trying another cut ---------------------------------------------- //

/** What the cut preview takes. The overlap may be at most half of the size: see `maxOverlap`. */
export const CUT_LIMITS = { chars: 200_000, minSize: 50, maxSize: 4000 } as const;

export const maxOverlap = (chunkSize: number): number => Math.floor(chunkSize / 2);

export interface ChunkPreviewRequest extends CutSizes {
  text: string;
}

export interface CutPassage {
  index: number;
  text: string;
  chars: number;
}

export interface ChunkPreview extends CutSizes {
  count: number;
  passages: CutPassage[];
}

/** How a text would be cut into passages. Nothing is stored. Each person has 120 of these a minute, and 1,000 a day. */
export function previewChunks(body: ChunkPreviewRequest, signal?: AbortSignal): Promise<ChunkPreview> {
  return apiFetch("/api/v1/study/chunk-preview", { method: "POST", body, signal });
}

// ---- How this server is set up --------------------------------------- //

/** A step that a server can leave out. */
export type SetupStep = "text_in_pictures" | "question_rewriting" | "second_reading" | "answer" | "server_indexes";

/** Why it does: a code to go by, which stays when the sentence beside it is reworded. */
export type SetupReason =
  /** In its settings. */
  | "switched_off"
  /** Switched off too, and its model would have to be downloaded first. */
  | "not_downloaded"
  /** A program or a model that it needs is not on this server. */
  | "not_installed"
  /** None is chosen. */
  | "no_chat_model"
  /** One is chosen, but it cannot be used right now. The admin reads why in Settings. */
  | "chat_model_not_in_use"
  /** One can, and it is not offered from where this request comes. */
  | "not_offered_here"
  /** The program with the chat model does not answer. */
  | "not_running"
  /** Everything is in a database, and there is no disk for the files of an index. */
  | "no_disk";

export interface StudySetup {
  hosted: boolean;
  cut: CutSizes;
  embedding: {
    model: string;
    /** How many numbers each passage becomes. */
    dimension: number;
    normalized: boolean;
  };
  search: {
    /** By word search and by meaning search each, or as many as are asked for if that is more. */
    passages_fetched: number;
    /** The k of reciprocal rank fusion: a passage scores 1 / (k + rank) in each search. */
    merge_constant: number;
    question_rewriting: {
      on: boolean;
      /** "multi_query": other phrasings. "hyde": an imagined answer. Named when it is off too. */
      methods: string[];
      /** Whether a follow-up is restated so that it can be searched for on its own. */
      follow_ups: boolean;
    };
    /** The model is named when it is off too. */
    second_reading: { on: boolean; model: string };
    /** To the chat model, unless the question asks for another number. */
    passages_sent: number;
  };
  /** Null while none is chosen, or the chosen one could not be taken. One that is named may still not be able to answer: `left_out` says so. */
  chat_model: {
    /** "groq", as the steps of an answer call it too. */
    provider: string;
    /** "Groq", for people. */
    provider_label: string;
    model: string;
    /** It is set in the server's environment, so nobody can change it on a page. */
    fixed?: boolean;
  } | null;
  limits: {
    largest_file_bytes: number;
    /** Null: no limit. */
    passages_per_account: number | null;
    /** On the whole server. Null: no limit. */
    passages_in_all: number | null;
  };
  /** What does not happen on this server and why, in the order it would. `why` is a sentence for people. */
  left_out: Array<{ step: SetupStep; reason: SetupReason; why: string }>;
}

/** The same for everyone who is signed in; it names no key and no address. */
export function getSetup(signal?: AbortSignal): Promise<StudySetup> {
  return apiFetch("/api/v1/study/setup", { signal });
}
