import * as React from "react";
import { act, configure, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { LabRoomProvider, useLabRoom, type LabRoomValue, type RoomIndex } from "@/components/indexes/lab/room";
import type { Conversation, SavedTurn } from "@/lib/ask/conversations";
import type { BuildRequest } from "@/lib/lab/client";
import { row } from "@/lib/lab/vectors";
import { signInAs } from "../../../setup/accountServer";
import { collection } from "../../../unit/lab/collection";
import { json, packed, standInForFetch, type Sent } from "../../../unit/studyServer";
import { threeFiles } from "../madeUp";

// These tests build and measure real indexes, and on a busy machine that takes longer than the usual second of waiting.
configure({ asyncUtilTimeout: 20_000 });
vi.setConfig({ testTimeout: 60_000 });

export const MODEL = "sentence-transformers/all-MiniLM-L6-v2";
const DIM = 16;
const { stored, questions } = collection(240, DIM, 8, 5);

/** What the app's hooks say about the person. A test file hands it to its mocks of `useAuth` and `useAsk`. */
export type Who = { id: string; library: { doc_id: string; chunk_count: number }[]; conversations: Conversation[] };

/** The person's side of the server. Change it as a test goes. */
export type Server = {
  /** How many passages they have. */
  passages: number;
  /** Takes the place of the answer to a request for vectors of texts. */
  onEmbed: ((texts: string[]) => Response | Promise<Response>) | null;
  sent: Sent[];
};

/** The texts of each request to turn some into vectors. */
export const embedded = ({ sent }: Server): string[][] => sent.filter(({ path }) => path === "/api/v1/lab/embed").map(({ body }) => (body as { texts: string[] }).texts);

/** The vectors the server gives for texts: the same one for the same text, near to the passages of some group. */
export const vectorsFor = (texts: readonly string[], model = MODEL) => {
  const at = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % questions.count, 7);
  return { model, dimension: DIM, normalized: true, vectors_b64: packed(texts.map((text) => [...row(questions, at(text))])) };
};

/** A conversation, its first question first. A pair is a follow-up and what it was restated to. */
export const conversation = (...asked: (string | [question: string, searchQuery: string])[]): Conversation => ({
  id: String(asked[0]), at: 1, lookIn: null,
  turns: asked.map((one, i): SavedTurn => {
    const [question, searchQuery] = typeof one === "string" ? [one, null] : one;
    return { id: `${i}`, question, searchQuery, mode: "answer", answer: "", sources: [], state: "done" };
  }),
});

let people = 0;

/** Signs in someone nobody was before, with this many passages in three files. The room lasts as long as the tab, so each test needs a person of its own. */
export function someoneNew(who: Who, passages = 120, conversations: Conversation[] = []): Server {
  window.localStorage.clear();
  who.id = `measurer-${++people}`;
  who.conversations = conversations;
  signInAs(who.id);
  const server: Server = { passages, onEmbed: null, sent: [] };
  has(who, server, passages);
  server.sent = standInForFetch(({ path, body }) => {
    if (path === "/api/v1/lab/vectors") return vectorsPage(server.passages);
    if (path === "/api/v1/lab/embed") {
      const { texts } = body as { texts: string[] };
      return server.onEmbed?.(texts) ?? vectorsFor(texts);
    }
    return json({ code: "not_found", message: `Nothing at ${path}` }, 404);
  });
  return server;
}

/** From now on the person has this many passages. The page learns of it when it is drawn again. */
export function has(who: Who, server: Server, passages: number): void {
  server.passages = passages;
  who.library = [{ doc_id: "all", chunk_count: passages }];
}

const vectorsPage = (count: number) => ({
  model: MODEL, dimension: DIM, normalized: true, total: count, offset: 0, count, passages: threeFiles(count),
  vectors_b64: packed(Array.from({ length: count }, (_, i) => [...row(stored, i)])),
});

/** The room as it is now. */
export const now = {} as { room: LabRoomValue };
function Watch() {
  now.room = useLabRoom();
  return null;
}

/** The real room with sections in it. */
export const InRoom = ({ children }: { children?: React.ReactNode }) => <LabRoomProvider><Watch />{children}</LabRoomProvider>;

/** Everything the room does by itself is done: the passages are in the lab, and the map is drawn. */
export const ready = () => waitFor(() => { expect(now.room.status).toBe("ready"); expect(now.room.projection).not.toBeNull(); });

/** Builds an index in the room and waits until the page shows it. */
export async function build(request: BuildRequest): Promise<RoomIndex> {
  let index: RoomIndex | null = null;
  await act(async () => { index = await now.room.build(request); });
  return index!;
}
