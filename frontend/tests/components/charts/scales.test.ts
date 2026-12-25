import { describe, expect, it } from "vitest";
import { along, linearAxis, logAxis } from "@/components/charts/scales";
import { formatComponent, formatRatio, formatScore, formatShare, formatTime } from "@/lib/utils/format";

describe("linearAxis", () => {
  it("covers the data with round numbers", () => {
    expect(linearAxis(0, 0.21).ticks).toEqual([0, 0.05, 0.1, 0.15, 0.2, 0.25]);
    expect(linearAxis(0.62, 1).ticks).toEqual([0.6, 0.7, 0.8, 0.9, 1]);
    expect(linearAxis(0, 18.4).ticks).toEqual([0, 5, 10, 15, 20]);
  });

  it("ends on the data where that is a round number", () => {
    expect(linearAxis(0.9, 1).ticks).toEqual([0.9, 0.92, 0.94, 0.96, 0.98, 1]);
    expect(linearAxis(0, 100).ticks).toEqual([0, 20, 40, 60, 80, 100]);
  });

  it("still has an axis when there is only one value, even nothing", () => {
    expect(linearAxis(0, 0).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(linearAxis(3, 3).ticks.length).toBeGreaterThan(1);
  });
});

describe("logAxis", () => {
  it("puts 2 and 5 between the powers of ten for a short span", () => {
    expect(logAxis(0.31, 18.4).ticks).toEqual([0.2, 0.5, 1, 2, 5, 10, 20]);
  });

  it("prints only powers of ten for a long one, and still ends close to the data", () => {
    expect(logAxis(0.09, 18.4)).toEqual({ from: 0.05, to: 20, ticks: [0.1, 1, 10], log: true });
  });

  it("covers the data from end to end", () => {
    for (const [min, max] of [[0.001, 0.1], [0.5, 0.7], [2, 5], [0.012, 11.9], [100, 100_000]]) {
      const { from, to, ticks } = logAxis(min, max);
      expect(from).toBeLessThanOrEqual(min);
      expect(to).toBeGreaterThanOrEqual(max);
      expect(ticks.length).toBeGreaterThan(1);
    }
  });

  it("gives a single value a step on either side", () => {
    expect(logAxis(1, 1).ticks).toEqual([0.5, 1, 2]);
    expect(logAxis(3, 3).ticks).toEqual([2, 5]);
  });
});

describe("along", () => {
  it("goes from 0 at one end to 1 at the other", () => {
    expect([0, 5, 20].map((value) => along(linearAxis(0, 20), value))).toEqual([0, 0.25, 1]);
  });

  it("gives every tenfold the same length on a logarithmic axis", () => {
    const at = [0.01, 0.1, 1, 10].map((value) => along(logAxis(0.01, 10), value));
    expect(at.map((v) => Number(v.toFixed(9)))).toEqual([0, 0.333333333, 0.666666667, 1]);
  });
});

describe("numbers as people read them", () => {
  it("never calls a share all or nothing when it is not", () => {
    expect([1, 0.9996, 0.996, 0.944, 0.94, 0.0004, 0].map(formatShare)).toEqual(["100%", ">99.9%", "99.6%", "94.4%", "94%", "<0.1%", "0%"]);
  });

  it("prints times to two figures, from a fraction of a millisecond to minutes", () => {
    expect([0, 0.0004, 0.0853, 0.62, 4.26, 42.4, 0.999, 996, 1249, 64_300, 200_000].map(formatTime)).toEqual(
      ["0 ms", "<0.001 ms", "0.085 ms", "0.62 ms", "4.3 ms", "42 ms", "1 ms", "1 s", "1.2 s", "1 min 4 s", "3 min 20 s"]);
  });

  it("prints scores to three figures with a real minus sign", () => {
    expect([12.74, 0.03252, -4.868, 0, 1234.4].map(formatScore)).toEqual(["12.7", "0.0325", "−4.87", "0", "1,234"]);
  });

  it("prints a number of a vector, and no minus before nothing", () => {
    expect([0.0312, -0.0121, -0.0001, 0].map(formatComponent)).toEqual(["0.031", "−0.012", "0.000", "0.000"]);
  });

  it("prints how many times as much", () => {
    expect([1.04, 1.36, 9.96, 38.4, 2000].map(formatRatio)).toEqual(["1", "1.4", "10", "38", "2,000"]);
  });
});
