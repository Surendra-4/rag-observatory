import { describe, expect, it } from "vitest";
import { elapsed, inLocalHours, known, offsetName, runningTotals, since, sum } from "@/components/admin/words";

describe("the words of the admin’s page", () => {
  it("says of a number that is missing that it is not known, and never takes it for none", () => {
    expect([known(null), known(undefined), known(0), known(12345)]).toEqual(["not known", "not known", "0", "12,345"]);
    expect([sum([null, null]), sum([1, null, 2]), sum([])]).toEqual([null, 3, null]);
  });

  it("counts how old something is to the second while that is short", () => {
    expect([400, 1000, 12_000, 60_000, 150_000, 3_600_000, 7_300_000].map(elapsed)).toEqual([
      "just now", "1 second ago", "12 seconds ago", "1 minute ago", "2 minutes ago", "1 hour ago", "2 hours ago",
    ]);
  });

  it("says when somebody was last here as people say it", () => {
    const now = new Date(2026, 11, 29, 15, 0).getTime();
    const at = (...when: [number, number, number, number, number]) => new Date(...when).toISOString();
    expect([
      at(2026, 11, 29, 14, 59), at(2026, 11, 29, 14, 59), at(2026, 11, 29, 9, 0), at(2026, 11, 28, 23, 59), at(2026, 11, 2, 12, 0),
    ].map((when) => since(when, now))).toEqual(["1 minute ago", "1 minute ago", "6 hours ago", "yesterday", "27 days ago"]);
    expect(since(new Date(now - 30_000).toISOString(), now)).toBe("just now");
    expect(since(at(2026, 8, 1, 12, 0), now)).toContain("2026");
  });

  it("puts the hours of UTC in the order of the reader’s clock, also half an hour off", () => {
    const counts = Array.from({ length: 24 }, (_, hour) => hour);
    const india = inLocalHours(counts, 330);
    expect(india[0]).toEqual({ from: 30, count: 19 }); // 19:00 in UTC is 00:30 in India
    expect(india.at(-1)).toEqual({ from: 1410, count: 18 });
    expect(india.find(({ from }) => from === 330)!.count).toBe(0);
    expect(inLocalHours(counts, 0).map(({ from, count }) => [from, count])).toEqual(counts.map((hour) => [hour * 60, hour]));
    const newYork = inLocalHours(counts, -300);
    expect(newYork[0]).toEqual({ from: 0, count: 5 });
    expect(newYork.reduce((all, { count }) => all + count, 0)).toBe(276);
    expect([offsetName(330), offsetName(0), offsetName(-300)]).toEqual(["UTC+05:30", "UTC+00:00", "UTC−05:00"]);
  });

  it("works the accounts of each day back from how many there are now", () => {
    expect(runningTotals(12, [0, 2, 1])).toEqual([9, 11, 12]);
    expect(runningTotals(12, [1, null, 1])).toEqual([null, 11, 12]);
    expect(runningTotals(null, [1, 1])).toEqual([null, null]);
    expect(runningTotals(1, [5, 5])).toEqual([0, 1]);
  });
});
