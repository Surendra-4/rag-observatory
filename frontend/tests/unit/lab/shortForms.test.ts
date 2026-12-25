import { describe, expect, it } from "vitest";
import type { Kept } from "@/lib/lab/parts";
import { lsh } from "@/lib/lab/parts/lsh";
import { sq } from "@/lib/lab/parts/sq";
import { dot } from "@/lib/lab/vectors";
import { collection, rowsOf, vectorsOf } from "./collection";

const { stored, questions } = collection(300, 24, 10, 1, 20);

/** Every score of every question. */
const scoresOf = (kept: Kept, count = stored.count) =>
  rowsOf(questions).map((question) => {
    const score = kept.scorer(question);
    return Array.from({ length: count }, (_, id) => score(id, -1));
  });

// What holds for each of the short forms a vector can be kept in.
describe.each([sq, lsh])("$name", (maker) => {
  const [spec] = maker.params;

  it("is the same for the same vectors, settings and seed", () => {
    const [first, second] = [7, 7].map((seed) => maker.train(stored, {}, seed, null));
    expect(second.bytes).toBe(first.bytes);
    expect(scoresOf(second)).toEqual(scoresOf(first));
  });

  it("does without the vectors once it is made", () => {
    const data = stored.data.slice();
    const kept = maker.train({ ...stored, data }, {}, 1, null);
    const before = scoresOf(kept);
    data.fill(0);
    expect(scoresOf(kept)).toEqual(before);
  });

  it("scores one question after another, whichever was prepared last", () => {
    const kept = maker.train(stored, {}, 1, null);
    const [first, second] = rowsOf(questions).map((question) => kept.scorer(question));
    const alone = scoresOf(kept);
    for (let id = 0; id < stored.count; id++) expect([first(id, -1), second(id, -1)]).toEqual([alone[0][id], alone[1][id]]);
  });

  it("works for one vector, for many that are the same, and for none", () => {
    const one = vectorsOf([[3, 1, 0, 2, 5]]);
    const near = vectorsOf([[3, 1, 1, 2, 4]]).data;
    const score = maker.train(one, {}, 1, null).scorer(near)(0, -1);
    expect(Math.abs(score - dot(near, 0, one.data, 0, 5))).toBeLessThan(0.1);

    const same = maker.train(vectorsOf(Array.from({ length: 200 }, () => [3, 1, 0, 2, 5])), {}, 1, null).scorer(near);
    expect(Array.from({ length: 200 }, (_, id) => same(id, -1))).toEqual(Array(200).fill(score));

    expect(() => maker.train({ data: new Float32Array(0), dim: 5, count: 0 }, {}, 1, null).scorer(near)).not.toThrow();
  });

  it("takes its settings to the nearest step within their range, and names itself after what it made", () => {
    const made = (value?: number) => {
      const settings = value === undefined ? {} : { [spec.key]: value };
      return [maker.train(stored, settings, 1, null).bytes, maker.factory(settings)];
    };
    expect(made(-5)).toEqual(made(spec.min));
    expect(made(1e6)).toEqual(made(spec.max));
    expect(made(spec.min + 0.6 * spec.step)).toEqual(made(spec.min + spec.step));
    expect(() => made(NaN)).toThrow(`${spec.label} must be a number, not “NaN”.`);
    expect(made()).toEqual(made(spec.default));
    expect(made(spec.min)).not.toEqual(made(spec.default));
  });

  it("reports its progress from 0 to 1 and never goes back", () => {
    const told: number[] = [];
    maker.train(collection(3000, 4, 5, 1, 1).stored, {}, 1, null, (done) => told.push(done));
    expect(told.length).toBeGreaterThan(3);
    expect(told).toEqual([...told].sort((a, b) => a - b));
    expect([told[0], told.at(-1)]).toEqual([0, 1]);
  });
});
