import { describe, expect, it } from "vitest";
import { applying, checkParams, fitParams, suggestedParams } from "@/lib/lab/recipes";
import type { ParamSpec } from "@/lib/lab/types";

const amount = (key: string, label: string, rest: Partial<ParamSpec>): ParamSpec =>
  ({ key, label, when: "build", min: 1, max: 96, step: 1, default: 48, ...rest });

// The choice comes last on purpose: which of the others apply depends on it.
const params: ParamSpec[] = [
  amount("bits", "Bits per number", { min: 4, max: 8, step: 2, default: 8, only: ({ form = 1 }) => form === 1 }),
  amount("m", "Pieces", { only: ({ form }) => form === 2 }),
  amount("form", "Short form", { min: 0, max: 2, default: 1, choices: [{ value: 0, label: "Whole vectors" }, { value: 1, label: "Rounded" }, { value: 2, label: "Compressed" }] }),
];
const recipe = { name: "Of parts", params };
const messages = (settings: Record<string, number>, of: Parameters<typeof checkParams>[0] = recipe) =>
  checkParams(of, settings, 1000, 384).map(({ message }) => message);

describe("the settings that apply", () => {
  it("are those whose part is chosen", () => {
    const keys = (settings: Record<string, number>) => applying(recipe, settings).map(({ key }) => key);
    expect(keys({})).toEqual(["bits", "form"]);
    expect(keys({ form: 0 })).toEqual(["form"]);
    expect(keys({ form: 2 })).toEqual(["m", "form"]);
  });
});

describe("what is wrong with a setting", () => {
  it("is that a choice is not one of those there are", () => {
    expect(messages({ form: 2 })).toEqual([]);
    expect(messages({ form: 3 })).toEqual(["Short form must be one of these: Whole vectors, Rounded, Compressed."]);
    expect(messages({ form: 0.5 })).toEqual(["Short form must be one of these: Whole vectors, Rounded, Compressed."]);
  });

  it("is nothing when it does not apply", () => {
    expect(messages({ form: 0, bits: -5, m: 500 })).toEqual([]);
    expect(messages({ form: 1, bits: -5, m: 500 })).toEqual(["Bits per number cannot be less than 4."]);
    expect(messages({ form: 0, bit: 4 })).toEqual(["Of parts has no setting called “bit”."]);
  });

  it("is not measured against a setting that does not apply", () => {
    const { params } = recipe;
    const cells = { name: "Cells", params: [...params, amount("nlist", "Cells", { only: ({ form }) => form === 1 }), amount("nprobe", "Cells searched", { when: "search" })] };
    expect(messages({ form: 1, nlist: 5, nprobe: 6 }, cells)).toEqual(["Cells searched cannot be more than the number of cells, 5."]);
    expect(messages({ form: 2, nlist: 5, nprobe: 6 }, cells)).toEqual([]);
    expect(suggestedParams(cells, 1000, 384, { form: 1, nlist: 5 })).toMatchObject({ nlist: 5, nprobe: 5 });
    expect(suggestedParams(cells, 1000, 384, { form: 2, nlist: 5 })).toEqual({ form: 2, m: 48, nprobe: 48 });
  });

  it("is, in two-part clusters, that more cells would be searched than there are pairs, or than can hold a passage", () => {
    const pairs = { name: "Two-part clusters", params: [amount("imi_bits", "Bits per half", { max: 8, default: 5 }), amount("nprobe", "Cells searched", { when: "search", max: 4 ** 8, default: 2000 })] };
    const wrong = (settings: Record<string, number>) => checkParams(pairs, settings, 300, 384).map(({ message }) => message);
    expect(wrong({ imi_bits: 3, nprobe: 64 })).toEqual([]);
    expect(wrong({ imi_bits: 3, nprobe: 65 })).toEqual(["Cells searched cannot be more than the number of cells, 64."]);
    expect(wrong({ imi_bits: 5, nprobe: 300 })).toEqual([]);
    expect(wrong({ imi_bits: 5, nprobe: 301 })).toEqual(["Cells searched cannot be more than the number of passages, 300."]);
    expect(suggestedParams(pairs, 300, 384)).toEqual({ imi_bits: 5, nprobe: 300 });
    expect(suggestedParams(pairs, 300, 384, { imi_bits: 2 })).toEqual({ imi_bits: 2, nprobe: 16 });
  });

  it("is that more numbers would be kept of a vector than it has", () => {
    const fewer = { name: "Fewer numbers", params: [amount("pca_d", "Numbers kept", { max: 512 })] };
    expect(messages({ pca_d: 384 }, fewer)).toEqual([]);
    expect(messages({ pca_d: 385 }, fewer)).toEqual(["Numbers kept cannot be more than the numbers in a vector, 384."]);
  });

  it("is what the recipe says of the settings together, once each is within its own range", () => {
    const strict = { ...recipe, problem: (key: string, { m }: Readonly<Record<string, number>>, dim: number) => (key === "m" && m > 20 ? `Not with ${dim}.` : null) };
    expect(messages({ form: 2, m: 20 }, strict)).toEqual([]);
    expect(messages({ form: 2, m: 21 }, strict)).toEqual(["Not with 384."]);
    expect(messages({ form: 2, m: 100 }, strict)).toEqual(["Pieces cannot be more than 96."]);
    expect(suggestedParams(strict, 1000, 384, { form: 2 })).toEqual({ form: 2, m: 20 });
  });
});

describe("suggested settings", () => {
  it("are what the recipe says for the ones before them, if it has a say", () => {
    const depending = { ...recipe, suggest: ({ key, default: usual }: ParamSpec, { form }: Readonly<Record<string, number>>, count: number, dim: number) => (key === "m" ? form * (count + dim) / 100 : usual) };
    expect(suggestedParams(depending, 1000, 500, { form: 2 })).toEqual({ form: 2, m: 30 });
    expect(suggestedParams(depending, 1000, 500)).toEqual({ form: 1, bits: 8 });
  });

  it("are fitted to those of the build when they are for the search, wherever they stand", () => {
    const cells = { name: "Cells", params: [amount("nprobe", "Cells searched", { when: "search" }), amount("nlist", "Cells", { default: 20 })] };
    expect(suggestedParams(cells, 1000, 384)).toEqual({ nlist: 20, nprobe: 20 });
  });

  it("are only those that apply with what is chosen, or with the choice that is suggested", () => {
    expect(suggestedParams(recipe, 1000, 384)).toEqual({ form: 1, bits: 8 });
    expect(suggestedParams(recipe, 1000, 384, { form: 0 })).toEqual({ form: 0 });
    expect(suggestedParams(recipe, 1000, 384, { form: 2 })).toEqual({ form: 2, m: 48 });
    expect(fitParams(recipe, 1000, 384, {}, { form: 2, m: 7, bits: 4 })).toEqual({ form: 2, m: 7 });
  });

  it("leave out what is chosen for a part that is not, but not what no part has: that is a mistake to be told of", () => {
    expect(suggestedParams(recipe, 1000, 384, { form: 2, bits: 4, m: 9 })).toEqual({ form: 2, m: 9 });
    expect(suggestedParams(recipe, 1000, 384, { form: 0, bit: 4 })).toEqual({ form: 0, bit: 4 });
  });
});
