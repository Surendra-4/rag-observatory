import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FOUND, FOUND_AS_SUGGESTED } from "@/components/home/found";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import { trueNearest } from "@/lib/lab/bench";
import { flat } from "@/lib/lab/flat";
import { recallOver } from "@/lib/lab/metrics";
import { RECIPES, suggestedParams } from "@/lib/lab/recipes";
import type { BasicKind, Recipe } from "@/lib/lab/types";
import { fromBase64, row } from "@/lib/lab/vectors";

/** As the lab compares its recipes: the 10 nearest, and the seed it builds with. */
const NEAREST = 10;
const SEED = 1;

const { dimension: dim, count, vectors: file } = libraryFile;
const vectors = { data: new Float32Array(new Uint8Array(readFileSync(path.join(__dirname, "../../public", file))).buffer), dim, count };
const questions = questionsFile.map(({ vector_b64 }) => row(fromBase64(vector_b64, dim), 0));
const truth = questions.map((question) => trueNearest(flat.build(vectors, {}, SEED), question, NEAREST));

const share = (recipe: Recipe, settings: Record<string, number>) => {
  const index = recipe.build(vectors, settings, SEED);
  return recallOver(questions.map((question) => index.search(question, NEAREST, settings).hits), truth, NEAREST).average;
};

it("has a number for every kind of index the lab builds", () => {
  expect(Object.keys(FOUND)).toEqual(RECIPES.map(({ kind }) => kind));
});

describe.each(RECIPES)("$name", (recipe) => {
  const suggested = suggestedParams(recipe, count, dim);

  it("finds the share of the nearest passages that the home page shows, with its search settings at their lowest", () => {
    const lowest = recipe.params.filter(({ when }) => when === "search").map(({ key, min }) => [key, min]);
    expect(share(recipe, { ...suggested, ...Object.fromEntries(lowest) })).toBeCloseTo(FOUND[recipe.kind as BasicKind], 6);
  });

  it("finds as much as the home page says with the settings the lab suggests", () => {
    expect(share(recipe, suggested)).toBeGreaterThanOrEqual(FOUND_AS_SUGGESTED);
  });
});
