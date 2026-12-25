import { describe, expect, it } from "vitest";
import { pq } from "@/lib/lab/pq";
import type { BuiltIndex } from "@/lib/lab/types";
import { collection, exactHits, recall, rowsOf } from "./collection";

const large = collection(3000, 32, 40, 1);
const wide = collection(500, 384, 12, 2);

function codesOf(index: BuiltIndex) {
  const anatomy = index.anatomy();
  if (anatomy.kind !== "pq") throw new Error(`unexpected ${anatomy.kind}`);
  return anatomy;
}

describe.each([
  ["3,000 vectors of 32 numbers", large, { m: 8 }],
  ["500 vectors of 384 numbers", wide, { m: 48 }],
])("pq over %s", (_, { stored, questions }, params) => {
  const index = pq.build(stored, params, 1);

  it("finds more than half of the true neighbours from codes alone, and nearly all once the best are re-checked", () => {
    const shares = [0, 20, 100].map((rerank) => recall(index, stored, questions, 10, { rerank }));
    expect(shares[0]).toBeGreaterThan(0.5);
    expect(shares[1]).toBeGreaterThan(shares[0]);
    expect(shares[2]).toBeGreaterThan(0.98);
  });

  it("as suggested, re-checks enough to find nearly all of them, and few beside what it scores", () => {
    expect(recall(index, stored, questions, 10)).toBeGreaterThan(0.95);
    expect(index.search(rowsOf(questions)[0], 10).compared).toBeLessThan(1.15 * stored.count);
  });

  it("takes a fraction of the space of the vectors", () => {
    expect(index.bytes).toBeLessThan((stored.count * stored.dim * 4) / 5);
  });
});

describe("pq", () => {
  const { stored, questions } = large;
  const index = pq.build(stored, { m: 8, nbits: 8 }, 1);

  it("scores as the real vectors do when every vector has an entry of its own, for every width of code and an uneven cut", () => {
    for (const nbits of [4, 5, 6, 7, 8]) {
      const few = collection(2 ** nbits, 30, 5, nbits, 10);
      const exact = pq.build(few.stored, { m: 7, nbits }, 1);
      expect(exact.params).toEqual({ m: 7, nbits });
      for (const question of rowsOf(few.questions)) {
        const { hits } = exact.search(question, 10, { rerank: 0 });
        exactHits(few.stored, question, 10).forEach((hit, i) => {
          expect(hits[i].id).toBe(hit.id);
          expect(hits[i].score).toBeCloseTo(hit.score, 5);
        });
      }
    }
  });

  it("finds more with more parts and with more bits, and takes more space for it", () => {
    for (const settings of [[4, 8, 16].map((m) => ({ m, nbits: 6 })), [4, 6, 8].map((nbits) => ({ m: 8, nbits }))]) {
      const built = settings.map((params) => pq.build(stored, params, 1));
      const shares = built.map((one) => recall(one, stored, questions, 10, { rerank: 0 }));
      for (let i = 1; i < built.length; i++) {
        expect(shares[i]).toBeGreaterThan(shares[i - 1]);
        expect(built[i].bytes).toBeGreaterThan(built[i - 1].bytes);
      }
    }
  });

  it("states the size of its codebooks and of its codes, which take no more bits than they need", () => {
    const bytes = (m: number, nbits: number) => pq.build(stored, { m, nbits }, 1).bytes;
    expect(bytes(8, 8)).toBe(256 * 32 * 4 + 3000 * 8);
    expect(bytes(8, 4)).toBe(16 * 32 * 4 + 3000 * 4);
    expect(bytes(5, 6)).toBe(64 * 32 * 4 + 3000 * 4); // 30 bits fill four bytes
  });

  it("does without the vectors unless the best are re-checked", () => {
    const data = stored.data.slice();
    const alone = pq.build({ ...stored, data }, { rerank: 0 }, 1);
    const before = rowsOf(questions).map((question) => alone.search(question, 10));
    data.fill(0);
    expect(rowsOf(questions).map((question) => alone.search(question, 10))).toEqual(before);
    expect(alone.keepsVectors).toBe(false);
    expect(pq.build(stored, {}, 1).keepsVectors).toBe(true);
  });

  it("re-checks as many as asked, and never fewer than it gives back", () => {
    for (const question of rowsOf(questions)) {
      const byCodes = index.search(question, 50, { rerank: 0 }).hits.map((hit) => hit.id);
      for (const [rerank, checked] of [[30, 30], [5, 10]]) {
        const { hits, steps, compared } = index.search(question, 10, { rerank, explain: true });
        const candidates = byCodes.slice(0, checked);
        expect(steps).toEqual([
          { type: "codes", scanned: 3000 },
          { type: "rerank", candidates },
        ]);
        expect(compared).toBe(3000 + checked);
        expect(hits).toEqual(exactHits(stored, question, 3000).filter((hit) => candidates.includes(hit.id)).slice(0, 10));
      }
      expect(index.search(question, 10, { rerank: 0, explain: true })).toMatchObject({ compared: 3000, steps: [{ type: "codes", scanned: 3000 }] });
    }
  });

  it("shows the codes it scores with: vectors share a score where they share all codes", () => {
    for (const nbits of [5, 8]) {
      const small = pq.build(stored, { m: 3, nbits }, 1);
      const { m, ksub, codes } = codesOf(small);
      expect([m, ksub, codes.length]).toEqual([3, 2 ** nbits, 3000 * 3]);
      expect(Math.max(...codes)).toBe(ksub - 1);
      const scores = small.search(rowsOf(questions)[0], 3000, { rerank: 0 }).hits.map((hit) => [codes.subarray(hit.id * 3, hit.id * 3 + 3).join(), hit.score]);
      const scoreOf = new Map(scores as [string, number][]);
      for (const [code, score] of scores) expect(scoreOf.get(String(code))).toBe(score);
      expect(new Set(scoreOf.values()).size).toBe(scoreOf.size);
    }
  });

  it("suggests parts of 8 numbers, codebooks that stay small beside the vectors, and a second look at a tenth of the passages, from 30 to 100, but at a third of few", () => {
    const [m, nbits, rerank] = pq.params;
    expect([1, 128, 384, 1e5].map((dim) => m.suggest?.(1000, dim))).toEqual([1, 16, 48, 128]);
    expect([1, 100, 300, 1000, 3000, 1e6].map((count) => nbits.suggest?.(count, 384))).toEqual([4, 4, 5, 6, 8, 8]);
    expect([1, 26, 60, 90, 281, 500, 1000, 1e6].map((count) => rerank.suggest?.(count, 384))).toEqual([10, 10, 20, 30, 30, 50, 100, 100]);
  });
});
