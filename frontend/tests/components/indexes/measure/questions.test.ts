import { describe, expect, it } from "vitest";
import { askedFor, mostPassages, mostToFind, pastQuestions, sameAsked, spreadOver, usuallyToFind, type Asked } from "@/components/indexes/lab/measure/questions";
import { conversation } from "./person";

const some = (count: number) => Array.from({ length: count }, (_, i) => `Question ${i + 1}?`);

describe("past questions", () => {
  it("come latest first, each once however it was typed, and a follow-up as the search it was restated to", () => {
    const latest = conversation("Who pays for repairs?", ["And for pets?", "Who pays for pets?"]);
    const before = conversation("What is a lease?", "who  PAYS for\nrepairs? ");
    expect(pastQuestions([latest, before])).toEqual(["Who pays for pets?", "Who pays for repairs?", "What is a lease?"]);
  });

  it("leave out what cannot be sent: nothing, or more than 2,000 characters", () => {
    expect(pastQuestions([conversation("  ", "a".repeat(2001), "b".repeat(2000))])).toEqual(["b".repeat(2000)]);
  });

  it("stop at the latest hundred", () => {
    const past = pastQuestions([conversation(...some(130))]);
    expect(past).toHaveLength(100);
    expect(past[0]).toBe("Question 130?");
  });
});

describe("passages in the place of questions", () => {
  it("are spread evenly, so that no file is left out", () => {
    expect(spreadOver(10, 5)).toEqual([1, 3, 5, 7, 9]);
    expect(spreadOver(4, 4)).toEqual([0, 1, 2, 3]);
  });

  it("are never the same one twice, nor one that is not there", () => {
    const rows = spreadOver(250, 200);
    expect(new Set(rows).size).toBe(200);
    expect(Math.max(...rows)).toBeLessThan(250);
  });

  it("are 200 at most", () => {
    expect([mostPassages(30), mostPassages(5000)]).toEqual([30, 200]);
  });
});

describe("how many to find", () => {
  it("starts at 10, or about a tenth of a small library, and never at more than there is", () => {
    expect([1, 3, 20, 50, 250, 5000].map(usuallyToFind)).toEqual([1, 3, 3, 5, 10, 10]);
  });

  it("goes up to 50", () => {
    expect([mostToFind(30), mostToFind(5000)]).toEqual([30, 50]);
  });
});

describe("what is asked", () => {
  it("is the person's own questions once there are 5 of them, and passages before that", () => {
    expect(askedFor({}, some(5), 250)).toEqual({ source: "past", list: some(5), k: 10 });
    expect(askedFor({}, some(4), 250)).toMatchObject({ source: "passages", k: 10 });
  });

  it("is what the person chose, as far as there is enough of it", () => {
    expect(askedFor({ source: "past", howMany: 2, k: 4 }, some(3), 250)).toEqual({ source: "past", list: ["Question 1?", "Question 2?"], k: 4 });
    expect(askedFor({ source: "past" }, some(3), 250).list).toHaveLength(3);
    expect(askedFor({ source: "passages", howMany: 90, k: 60 }, some(9), 30)).toEqual({ source: "passages", list: spreadOver(30, 30), k: 30 });
  });

  it("is passages when there are no past questions to choose", () => {
    expect(askedFor({ source: "past" }, [], 250)).toMatchObject({ source: "passages", list: { length: 50 } });
  });

  it("is the same only with the same questions and as many to find", () => {
    const asked: Asked = { source: "past", list: ["One?", "Two?"], k: 5 };
    expect(sameAsked(asked, { source: "past", list: ["One?", "Two?"], k: 5 })).toBe(true);
    const others: Asked[] = [{ ...asked, k: 6 }, { ...asked, list: ["One?"] }, { ...asked, list: ["One?", "Three?"] }, { source: "passages", list: [0, 1], k: 5 }];
    expect(others.map((other) => sameAsked(asked, other))).toEqual([false, false, false, false]);
  });
});
