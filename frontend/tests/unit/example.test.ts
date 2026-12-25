import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import type { ExampleDocument, ExampleLibrary, ExampleQuestion } from "@/lib/example/types";
import { flat } from "@/lib/lab/flat";
import { dot, fromBase64, row } from "@/lib/lab/vectors";
import type { Vectors } from "@/lib/lab/types";

/**
 * What the compiler makes of a JSON file that fits T: a word is any string, and where T allows any key,
 * each entry of a list also has the keys of the others, as undefined.
 */
type InJson<T> =
  T extends string ? string
  : T extends boolean ? boolean
  : T extends object ? { [K in keyof T]: string extends K ? InJson<T[K]> | undefined : InJson<T[K]> }
  : T;

// The compiler checks the shape of both files here. The words and the numbers in them are checked below.
const library = (libraryFile satisfies InJson<ExampleLibrary>) as ExampleLibrary;
const questions = (questionsFile satisfies InJson<ExampleQuestion[]>) as unknown as ExampleQuestion[];

const inFrontend = (...parts: string[]) => readFileSync(path.join(__dirname, "../..", ...parts));
const vectorFile = inFrontend("public", library.vectors);
const vectors: Vectors = {
  data: new Float32Array(new Uint8Array(vectorFile).buffer),
  dim: library.dimension,
  count: library.count,
};
const passage = new Map(library.passages.map((p) => [p.chunk_id, p]));
const ids = (list: Array<{ chunk_id: string }>) => list.map((p) => p.chunk_id);
const fileOf = (chunkId: string) => library.documents.find((d) => d.doc_id === passage.get(chunkId)?.doc_id);

describe("the example's files", () => {
  it("have one vector of length 1 for each passage", () => {
    expect(library.passages).toHaveLength(library.count);
    expect(vectorFile.byteLength).toBe(library.count * library.dimension * 4);
    for (let i = 0; i < library.count; i++) {
      expect(dot(row(vectors, i), 0, row(vectors, i), 0, library.dimension)).toBeCloseTo(1, 4);
    }
  });

  it("list every file's passages in order, under the file they are from", () => {
    const kinds: Record<ExampleDocument["kind"], true> = { notes: true, book: true, report: true, table: true };
    expect(passage.size).toBe(library.count);
    expect(library.passages.map((p) => [p.doc_id, p.document_name, p.chunk_index])).toEqual(
      library.documents.flatMap((d) => Array.from({ length: d.chunk_count }, (_, i) => [d.doc_id, d.document_name, i])),
    );
    for (const d of library.documents) {
      expect(kinds[d.kind]).toBe(true);
      expect(new URL(d.source).protocol).toBe("https:");
      expect(inFrontend("src/content/example/sources", d.document_name).byteLength).toBeGreaterThan(0);
    }
    for (const p of library.passages) expect(p.chars).toBe([...p.text].length);
  });

  it("stay small enough for a page", () => {
    const json = ["library.json", "questions.json"].map((name) => inFrontend("src/content/example", name).byteLength);
    expect(json[0] + json[1]).toBeLessThan(400_000);
    expect(vectorFile.byteLength).toBeLessThan(1_200_000);
  });
});

describe("the five questions", () => {
  it("open with one where the two searches have no passage in common", () => {
    expect(questions).toHaveLength(5);
    const { word_search, meaning_search } = questions[0].steps;
    const byWord = new Set(ids(word_search.lists[0].passages));
    expect(ids(meaning_search.lists[0].passages).filter((id) => byWord.has(id))).toEqual([]);
  });

  it("have one answered from the table alone, and one answered from two files", () => {
    const files = questions.map((q) => new Set(q.citations.map((c) => fileOf(c.chunk_id))));
    expect(files.some((from) => [...from].every((d) => d?.kind === "table"))).toBe(true);
    expect(files.some((from) => from.size > 1)).toBe(true);
  });
});

describe.each(questions)("$question", ({ question, answer, citations, vector_b64, steps }) => {
  const [byWord] = steps.word_search.lists;
  const [byMeaning] = steps.meaning_search.lists;
  const sent = ids(steps.sent_on.passages);

  it("names only passages of the example, as they are", () => {
    const lists = [byWord, byMeaning, steps.merge, steps.second_reading, steps.sent_on];
    const named = lists.flatMap((list) => ids(list.passages));
    expect(new Set(Object.keys(steps.passages))).toEqual(new Set(named));
    for (const [id, shown] of Object.entries(steps.passages)) {
      const whole = passage.get(id);
      expect({ ...shown, chunk_id: id }).toEqual({ ...whole, text: whole?.text.slice(0, 2000) });
    }
  });

  it("goes on in each step with what the step before it found", () => {
    expect(steps).toMatchObject({
      timings: "withheld",
      question: {
        asked: question, searched: question,
        restated: { ran: false, reason: "first_question" }, reworded: { ran: false, reason: "switched_off" },
      },
      word_search: { ran: true }, meaning_search: { ran: true, method: "scan" }, merge: { ran: true },
      second_reading: { ran: true }, sent_on: { ran: true }, prompt: { ran: true }, answer: { ran: true, ended: "complete" },
    });
    for (const list of [byWord, byMeaning, steps.merge, steps.second_reading]) {
      expect(list.passages.map((p) => p.rank)).toEqual(list.passages.map((_, i) => i + 1));
      expect(list.passages.map((p) => p.score)).toEqual(list.passages.map((p) => p.score).sort((a, b) => b - a));
    }

    const ranks = new Map<string, Record<string, number>>();
    for (const list of [byMeaning, byWord]) {
      for (const p of list.passages) ranks.set(p.chunk_id, { ...ranks.get(p.chunk_id), [list.label]: p.rank });
    }
    expect(new Map(steps.merge.passages.map((p) => [p.chunk_id, p.ranks]))).toEqual(ranks);
    for (const p of steps.merge.passages) {
      expect(p.score).toBeCloseTo(Object.values(p.ranks).reduce((sum, rank) => sum + 1 / (steps.merge.rrf_k + rank), 0), 5);
    }

    expect(ids(steps.second_reading.passages).sort()).toEqual(ids(steps.merge.passages).slice(0, steps.merge.kept).sort());
    expect(sent).toEqual(ids(steps.second_reading.passages).slice(0, steps.second_reading.kept));
    expect(sent).toHaveLength(steps.sent_on.k);
  });

  it("puts the question and the passages sent on in the prompt, numbered", () => {
    const [system, user] = steps.prompt.messages;
    expect(steps.prompt.messages.map((m) => m.role)).toEqual(["system", "user"]);
    const mark = user.content.slice(4, 16);
    expect(user.content).toBe(
      `=== ${mark} passages begin ===\n${sent.map((id, i) => `[${i + 1}] ${passage.get(id)?.text}`).join("\n\n")}\n=== ${mark} passages end ===\n\nQuestion: ${question}`,
    );
    expect(system.content).toBe(questions[0].steps.prompt.messages[0].content); // the rules are the same for every question
  });

  it("cites only passages that were sent on, by words that are in them", () => {
    const numbers = [...answer.matchAll(/\[(\d+)\]/g)].map((found) => Number(found[1]));
    expect(numbers.length).toBeGreaterThan(0);
    expect(new Set(numbers)).toEqual(new Set(citations.map((c) => c.rank)));
    for (const { rank, chunk_id, quote } of citations) {
      expect(chunk_id).toBe(sent[rank - 1]);
      expect(passage.get(chunk_id)?.text).toContain(quote);
    }
  });

  it("finds in the browser what the meaning search found, from the question's vector", () => {
    const query = fromBase64(vector_b64, library.dimension).data;
    const { hits } = flat.build(vectors, {}, 0).search(query, byMeaning.passages.length);
    expect(hits.map((hit) => library.passages[hit.id].chunk_id)).toEqual(ids(byMeaning.passages));
    hits.forEach((hit, i) => expect(hit.score).toBeCloseTo(byMeaning.passages[i].score, 3));
  });
});
