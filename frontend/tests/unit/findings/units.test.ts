import { afterEach, describe, expect, it, vi } from "vitest";
import { headed, isUnit, labelled, print, printerFor, unfit, withCommas } from "@/lib/findings/units";

afterEach(() => vi.restoreAllMocks());

describe("a number in a sentence", () => {
  it.each([
    [0.86, "share", "86%"],
    [0.968, "share", "96.8%"],
    [0.9999, "share", ">99.9%"],
    [1.4, "ms", "1.4 ms"],
    [0.0853, "ms", "0.085 ms"],
    [0.042, "s", "42 ms"],
    [0.00028, "s", "0.28 ms"],
    [0.9996, "s", "1 s"],
    [0, "s", "0 s"],
    [4.31, "s", "4.3 s"],
    [60, "s", "1 min"],
    [95.4, "s", "1 min 35 s"],
    [3599.7, "s", "1 h"],
    [8040, "s", "2 h 14 min"],
    [16129, "count", "16,129"],
    [24.61, "count", "24.6"],
    [-3, "count", "−3"],
    [1536, "bytes", "1.5 KB"],
    [500, "chars", "500 characters"],
    [1600, "chars", "1,600 characters"],
    [1, "chars", "1 character"],
    [3.21, "times", "3.2 times"],
    [38.4, "times", "38 times"],
    [0.05, "times", "0.05 times"],
    [0.7421, "plain", "0.742"],
    [60, "plain", "60"],
    [-5.2, "plain", "−5.2"],
    [-0.0001, "plain", "0"],
    // A half goes up, whatever the computer holds in the place of the decimal.
    [0.2865, "plain", "0.287"],
    [0.3275, "plain", "0.328"],
    [-0.2865, "plain", "−0.287"],
    [0.5085, "share", "50.9%"],
    [0.4915, "share", "49.2%"],
    [0.955, "ms", "0.96 ms"],
    [0.000955, "s", "0.96 ms"],
    [15.36, "times", "15 times"],
    [9.96, "times", "10 times"],
    [0.0000004, "plain", "0"],
  ] as const)("%s as %s is %s", (value, unit, printed) => {
    expect(print(value, unit)).toBe(printed);
  });

  it("is written the same for a reader whose browser speaks German", () => {
    const own = Number.prototype.toLocaleString;
    vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number, locale = "de-DE", options) {
      return own.call(this, locale, options);
    });
    expect([print(16129, "count"), print(0.7421, "plain"), print(1600, "chars")]).toEqual(["16,129", "0.742", "1,600 characters"]);
  });
});

describe("a value with its name", () => {
  it("says what is counted once", () => {
    expect(labelled("Passage size", 500, "chars")).toBe("Passage size: 500 characters");
    expect(labelled("Characters sent", 3637, "chars")).toBe("Characters sent: 3,637");
    expect(labelled("Passages read again", 20, "count")).toBe("Passages read again: 20");
  });
});

describe("words from a results file", () => {
  it("get the comma in a long number that counts something, and in no other", () => {
    expect(withCommas("1024 bits")).toBe("1,024 bits");
    expect(withCommas("12000 characters of 10000 passages, 512 bits")).toBe("12,000 characters of 10,000 passages, 512 bits");
    for (const same of ["1,024 bits", "the release of January 2021", "MiniLM-1024 bits", "revision 1110a24", "0.12345 ms"]) expect(withCommas(same)).toBe(same);
  });
});

describe("a number that its unit cannot have", () => {
  it("is not printed, because it would look like one that was measured", () => {
    expect(() => print(86, "share")).toThrow("86 cannot be printed as “share”");
    expect(() => print(-2, "ms")).toThrow("below zero");
    expect(() => printerFor("share", [0.2, 86])(86)).toThrow("between 0 and 1");
    expect(() => printerFor("count", [Number.NaN])(Number.NaN)).toThrow("no number");
  });
});

describe("numbers under each other or along an axis", () => {
  const all = (unit: Parameters<typeof print>[1], values: number[]) => values.map(printerFor(unit, values));

  it("have the same decimals, so that they line up", () => {
    expect(all("share", [0.8, 0.864, 1])).toEqual(["80.0%", "86.4%", "100.0%"]);
    expect(all("plain", [0.7, 0.742, 12])).toEqual(["0.700", "0.742", "12.000"]);
    expect(all("share", [0.8, 0.9])).toEqual(["80%", "90%"]);
  });

  it("keep two figures where the size decides how exact they are", () => {
    expect(all("ms", [0.0853, 1.4, 250])).toEqual(["0.085 ms", "1.4 ms", "250 ms"]);
    expect(all("bytes", [48, 1536])).toEqual(["48 B", "1.5 KB"]);
  });

  it("never get a nought in the place of a digit that was rounded away", () => {
    expect(all("times", [1, 2.453, 15.36, 27.19, 59.657])).toEqual(["1×", "2.5×", "15×", "27×", "60×"]);
    expect(all("count", [24.61, 1234.56])).toEqual(["24.6", "1,235"]);
  });

  it("leave a unit that is a word to the heading, which says it once", () => {
    expect(all("chars", [500, 1600])).toEqual(["500", "1,600"]);
    expect(headed("Passage size", "chars")).toBe("Passage size, in characters");
    expect(headed("Characters in a passage", "chars")).toBe("Characters in a passage");
    expect(headed("Time per question", "ms")).toBe("Time per question");
  });
});

describe("what a number can be", () => {
  it("knows the units of the contract and no others", () => {
    expect(["share", "ms", "s", "count", "bytes", "chars", "times", "plain"].every(isUnit)).toBe(true);
    expect(["percent", "text", "toString", undefined].some(isUnit)).toBe(false);
  });

  it("finds a number that would be printed as another one", () => {
    expect(unfit(86, "share")).toMatch(/between 0 and 1/);
    expect(unfit(-0.03, "share")).toMatch(/between 0 and 1/);
    expect(unfit(-2, "ms")).toMatch(/below zero/);
    expect(unfit(Number.NaN, "plain")).toMatch(/no number/);
    expect([unfit(0, "share"), unfit(1, "share"), unfit(-5.2, "plain"), unfit(-3, "count"), unfit(0, "ms")]).toEqual([null, null, null, null, null]);
  });
});
