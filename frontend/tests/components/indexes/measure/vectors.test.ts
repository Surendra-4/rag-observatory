import { afterEach, describe, expect, it, vi } from "vitest";
import { OtherModelError, searchesFor, vectorOf, vectorsOf } from "@/components/indexes/lab/measure/vectors";
import type { PassageVectors } from "@/lib/api/lab";
import { rowsOf } from "../../../unit/lab/collection";
import { json, packed, refusedForNow, standInForFetch } from "../../../unit/studyServer";
import { MODEL, vectorsFor } from "./person";

afterEach(() => vi.unstubAllGlobals());

/** Someone's passages. Only the model and the length of a vector matter here. */
const passages = (): PassageVectors => ({ model: MODEL, passages: [], leftOut: 0, vectors: { data: new Float32Array(0), dim: 16, count: 0 } });
const some = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Question ${from + i}?`);
const textsOf = (body: unknown) => (body as { texts: string[] }).texts;
/** Answers as the server does, or as `instead` says, and keeps the texts of every request. */
function server(instead: (request: number) => Response | null = () => null): string[][] {
  const asked: string[][] = [];
  standInForFetch(({ body }) => {
    asked.push(textsOf(body));
    return instead(asked.length) ?? vectorsFor(textsOf(body));
  });
  return asked;
}

describe("the vectors of questions", () => {
  it("are asked for 16 at a time, come back in the order of the questions, and say how far they are", async () => {
    const asked = server();
    const heard: [number, number][] = [];
    const texts = some(1, 20);
    const vectors = await vectorsOf(passages(), texts, { onProgress: (done, of) => heard.push([done, of]) });
    expect(asked).toEqual([some(1, 16), some(17, 20)]);
    expect(heard).toEqual([[0, 20], [16, 20]]);
    expect(vectors).toMatchObject({ dim: 16, count: 20 });
    const single = await vectorsOf(passages(), ["Question 18?"]);
    expect(rowsOf(vectors)[17]).toEqual(rowsOf(single)[0]);
  });

  it("are asked for once, however often they are used", async () => {
    const asked = server();
    const data = passages();
    expect(searchesFor(data, some(1, 33))).toBe(3);
    await vectorsOf(data, some(1, 3));
    expect(searchesFor(data, some(1, 3))).toBe(0);
    const again = await vectorsOf(data, ["Question 2?", "Question 4?", "Question 2?"]);
    expect(asked).toEqual([some(1, 3), ["Question 4?"]]);
    expect(rowsOf(again)[0]).toEqual(vectorOf(data, "Question 2?"));
    expect(rowsOf(again)[2]).toEqual(rowsOf(again)[0]);
  });

  it("cost by how long they are together: a search for every 2,000 characters begun, in each request of 16", () => {
    const long = (n: number, characters: number) => Array.from({ length: n }, (_, i) => `${i}`.padEnd(characters, "."));
    const cost = (texts: string[]) => searchesFor(passages(), texts);
    expect([cost([]), cost(long(16, 125)), cost(long(16, 126)), cost(long(1, 2000)), cost(long(17, 1000))]).toEqual([0, 1, 2, 1, 9]);
    // The server counts an emoji as one character, and a string has two for it.
    expect(cost(["🙂".repeat(2000)])).toBe(1);
  });

  it("belong to the passages they are compared with: for others they are asked for again", async () => {
    server();
    await vectorsOf(passages(), ["Question 1?"]);
    expect(vectorOf(passages(), "Question 1?")).toBeNull();
    expect(searchesFor(passages(), ["Question 1?"])).toBe(1);
  });

  it("stay when a later request is refused, so that they are not paid for twice", async () => {
    const asked = server((request) => (request === 2 ? refusedForNow() : null));
    const data = passages();
    await expect(vectorsOf(data, some(1, 20))).rejects.toThrow("Too many searches. Try again in 20 seconds.");
    await vectorsOf(data, some(1, 20));
    expect(asked[2]).toEqual(some(17, 20));
  });

  it("are refused where one did not come whole, and asked for again: zeros in its place would find made-up passages", async () => {
    const short = (texts: string[]) => ({ ...vectorsFor(texts), dimension: 8, vectors_b64: packed(texts.map(() => Array.from({ length: 8 }, () => 0.5))) });
    const asked = server((request) => (request === 1 ? json(short(["Question 1?"])) : null));
    const data = passages();
    await expect(vectorsOf(data, ["Question 1?"])).rejects.toThrow("No whole vector came for the question “Question 1?”, so nothing can be measured with it. Try again.");
    expect(await vectorsOf(data, ["Question 1?"])).toMatchObject({ dim: 16, count: 1 });
    expect(asked).toHaveLength(2);
  });

  it("are not taken from another model than the one the passages went through", async () => {
    server(() => json(vectorsFor(["Question 1?"], "another-model")));
    const data = passages();
    await expect(vectorsOf(data, ["Question 1?"])).rejects.toBeInstanceOf(OtherModelError);
    expect(vectorOf(data, "Question 1?")).toBeNull();
  });
});
