import { configure } from "@testing-library/react";
import { vi } from "vitest";
import { signInAs } from "../../setup/accountServer";
import { DIM, json, packed, standInForFetch, vectorOf, vectorsPage, type Files, type Sent } from "../../unit/studyServer";

// Tests with this library build real indexes, and on a busy machine that takes longer than the usual second of waiting.
configure({ asyncUtilTimeout: 20_000 });
vi.setConfig({ testTimeout: 60_000 });

/** A person's files on the server, and what may stand in the way of a page of vectors. Change them as a test goes. */
export type Library = {
  files: Files;
  /** What the server turns text into vectors with. */
  model: string;
  onVectors: (() => Response | Promise<unknown> | undefined) | null;
  /** Every request so far. */
  sent: Sent[];
};

let people = 0;

/** Signs in someone nobody was before, with these files. The room lasts as long as the tab, so each test needs a person of its own. */
export function someoneNew(who: { id: string }, files: Files): Library {
  window.localStorage.clear();
  who.id = `builder-${++people}`;
  signInAs(who.id);
  const library: Library = { files, model: "sentence-transformers/all-MiniLM-L6-v2", onVectors: null, sent: [] };
  library.sent = standInForFetch(async (s) => {
    if (s.path === "/api/v1/lab/vectors") {
      const page = { ...vectorsPage(library.files, s.query), model: library.model };
      const instead = await library.onVectors?.();
      return instead instanceof Response ? instead : page;
    }
    if (s.path === "/api/v1/lab/embed") {
      const { texts } = s.body as { texts: string[] };
      return { model: library.model, dimension: DIM, normalized: true, vectors_b64: packed(texts.map((text) => vectorOf(text, text.length))) };
    }
    if (s.path === "/api/v1/documents") {
      const documents = Object.entries(library.files).map(([doc_id, chunk_count]) => ({ doc_id, document_name: `${doc_id}.pdf`, chunk_count }));
      return { documents, total_documents: documents.length, total_chunks: 0, request_id: "r" };
    }
    if (s.path === "/api/v1/study/setup") return { hosted: true, left_out: [{ step: "server_indexes", why: "This server has no disk of its own." }] };
    if (s.path === "/api/v1/conversations/sync") return { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, request_id: "r" };
    return json({ code: "not_found", message: `Nothing at ${s.path}` }, 404);
  });
  return library;
}
