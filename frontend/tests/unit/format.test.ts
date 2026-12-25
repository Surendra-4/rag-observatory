import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatNumber,
  formatUptime,
  formatWhen,
} from "@/lib/utils/format";

describe("formatNumber", () => {
  it("groups a number the same way whatever language the machine speaks", () => {
    // Not `(1234567).toLocaleString()`: on a machine set to en-IN that is 12,34,567, and the server and the browser would differ.
    expect(formatNumber(1234567)).toBe("1,234,567");
    expect(formatNumber(412709)).toBe("412,709");
    expect(formatNumber(999)).toBe("999");
  });
});

it("says a word for what it was not told, since a screen reader passes over a dash", () => {
  expect([formatNumber(null), formatBytes(undefined)]).toEqual(["unknown", "unknown"]);
  // As their sentences go on: "Running for", and "built" or "added".
  expect([formatUptime(null), formatWhen(null)]).toEqual(["an unknown time", "at an unknown time"]);
});

describe("formatBytes", () => {
  it("returns bytes for small values", () => {
    expect(formatBytes(500)).toBe("500 B");
  });
  it("returns KB for medium values", () => {
    // Sub-10 values keep one decimal for finer readability.
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(20 * 1024)).toBe("20 KB");
  });
  it("returns MB for large values", () => {
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(15 * 1024 * 1024)).toBe("15 MB");
  });
});

describe("formatUptime", () => {
  it("under a minute", () => {
    expect(formatUptime(42)).toBe("42s");
  });
  it("includes minutes", () => {
    expect(formatUptime(125)).toBe("2m 5s");
  });
  it("includes hours when applicable", () => {
    expect(formatUptime(3661)).toBe("1h 1m 1s");
  });
});
