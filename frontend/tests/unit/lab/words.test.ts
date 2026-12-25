import { expect, it } from "vitest";
import { howManyOf, inARow } from "@/lib/lab/words";

it("says how many of a number of things, never more than there are and never all where some are left out", () => {
  expect([howManyOf(17.4, 26), howManyOf(25.9, 26), howManyOf(26, 26), howManyOf(52, 26), howManyOf(1234.5, 3000), howManyOf(0, 5)]).toEqual(["17", "25", "all 26", "all 26", "1,235", "0"]);
});

it("names things one after another, however many there are", () => {
  expect([[], ["speed"], ["speed", "memory"], ["speed", "build time", "memory"]].map(inARow)).toEqual(["", "speed", "speed and memory", "speed, build time and memory"]);
});
