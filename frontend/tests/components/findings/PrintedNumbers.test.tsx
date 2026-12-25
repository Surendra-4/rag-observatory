import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BarRows } from "@/components/findings/BarRows";
import { ResultTable } from "@/components/findings/ResultTable";
import { drawingOf } from "@/components/findings/sweep";
import { SweepTable } from "@/components/findings/SweepTable";
import { POSTS } from "@/content/findings";
import { quoted } from "@/lib/findings/text";
import type { Table, Unit } from "@/lib/findings/types";
import { print, printerFor } from "@/lib/findings/units";
import { post as sample } from "../../setup/samplePost";

/*
 * Every number that a post prints, held against the one in its results file. The check does not know how the pages round. It
 * takes the printed words apart and asks whether they are the number of the file, rounded once at their last figure, a half up.
 */

/** In parts so small that every decimal of the files is a whole number of them, and a half is a half. */
const exactly = (number: number | string): bigint => {
  const [digits, power = "0"] = String(number).split("e");
  const [whole, part = ""] = digits.split(".");
  const places = 15 + Number(power) - part.length;
  return places >= 0 ? BigInt(whole + part) * 10n ** BigInt(places) : BigInt(whole + part) / 10n ** BigInt(-places);
};

/** What the words after a number multiply it by, to come to what the file counts in. */
const TIMES: Readonly<Record<string, number | string>> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };
const IN_MS: Readonly<Record<string, number>> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 };

/** What a number says, and how much its last figure counts for: "−4.6" is 4.6 below zero, to a tenth. */
function read(printed: string, unit: Unit): { says: bigint; step: bigint } {
  const parts = [...printed.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(%|×|[A-Za-z]+)?/g)].map(([, number, word = ""]) => ({ number: number.replaceAll(",", ""), word }));
  const isTime = unit === "ms" || unit === "s";
  const size = (word: string): bigint => {
    if (unit === "share") return exactly("0.01");
    if (isTime) return exactly(IN_MS[word]) / (unit === "s" ? 1000n : 1n);
    return exactly(unit === "bytes" ? TIMES[word] : 1);
  };
  const ONE = exactly(1);
  const says = parts.reduce((sum, { number, word }) => sum + (exactly(number) * size(word)) / ONE, 0n);
  const { number, word } = parts[parts.length - 1];
  const decimals = /\.(\d+)/.exec(number)?.[1].length ?? 0;
  let last = exactly(`1e-${decimals}`);
  // A time is written to two figures: the nought of "120 ms" holds the place and says nothing.
  if (isTime && parts.length === 1 && !decimals && (word === "ms" || word === "s") && number.length > 2) last = exactly(`1e${number.length - 2}`);
  return { says: printed.includes("−") ? -says : says, step: (last * size(word)) / ONE };
}

/** What is wrong with a number as it is printed, if anything. */
function wrongWith(printed: string, value: number, unit: Unit): string | null {
  const said = `${value} as “${printed}”`;
  if (/[<>]/.test(printed)) {
    const { says } = read(printed, unit);
    return (printed.includes("<") ? value > 0 && exactly(value) < says : value < 1 && exactly(value) > says) ? null : said;
  }
  const { says, step } = read(printed, unit);
  const [far, size] = [exactly(Math.abs(value)) - (says < 0n ? -says : says), exactly(value)];
  if (says !== 0n && says < 0n !== size < 0n) return said;
  // From half a step below what is printed up to, and without, half a step above it.
  return 2n * far >= -step && 2n * far < step ? null : said;
}

/** The figures of a number, without its unit and without noughts at the end of its decimals. */
const bare = (printed: string): string => printed.replace(/ (?:times|characters?)$|×$/, "").replace(/(\.\d*?)0+(?=\D*$)/, "$1").replace(/\.(?=\D*$)/, "");

describe("the check itself", () => {
  it.each([
    [15.36, "times", "15×"], [15.36, "times", "15.4×"], [0.86, "share", "86.0%"], [0.5085, "share", "50.9%"], [0.2865, "plain", "0.287"], [-4.6, "plain", "−4.6"], [116.7, "ms", "120 ms"],
    [230.72, "s", "3 min 51 s"], [0.00024248, "s", "0.24 ms"], [13720000, "bytes", "13 MB"], [100000, "count", "100,000"], [0.9999, "share", ">99.9%"], [0, "ms", "0 ms"],
  ] as const)("lets %s as %s be “%s”", (value, unit, printed) => expect(wrongWith(printed, value, unit)).toBeNull());

  it.each([
    [15.36, "times", "15.0×"], [27.19, "times", "27.0×"], [0.5085, "share", "50.8%"], [0.2865, "plain", "0.286"], [4.6, "plain", "−4.6"], [116.7, "ms", "110 ms"],
    [230.72, "s", "3 min 50 s"], [1, "share", ">99.9%"], [1234.56, "count", "1,235.0"],
  ] as const)("does not let %s as %s be “%s”", (value, unit, printed) => expect(wrongWith(printed, value, unit)).not.toBeNull());
});

/** The words of an element, piece by piece. */
const pieces = (element: Element): string[] =>
  [...element.childNodes].flatMap((node) => (node.nodeType === Node.TEXT_NODE ? [node.textContent!] : node instanceof Element ? pieces(node) : []));

const rowsOf = (element: React.ReactElement): string[][] => {
  const { container, unmount } = render(element);
  const rows = within(container).getAllByRole("row").slice(1).map((row) => pieces(row));
  unmount();
  return rows;
};

/** Each number of a table with what the page prints for it. */
function numbersIn(table: Table): { value: number; unit: Unit; printed: string }[] {
  const rows = rowsOf(<ResultTable table={table} />);
  return table.rows.flatMap((row, i) => {
    const columns = table.columns.filter((column): column is typeof column & { unit: Unit } => column.unit !== "text" && typeof row[column.key] === "number");
    const words = new Set(table.columns.flatMap(({ key }) => (typeof row[key] === "string" ? [String(row[key])] : [])));
    const printed = rows[i].filter((piece) => /^[−<>]?\d/.test(piece) && !words.has(piece.replaceAll(",", "")) && !words.has(piece));
    expect(printed, `${table.title}, row ${i + 1}`).toHaveLength(columns.length);
    return columns.map(({ key, unit }, c) => ({ value: Number(row[key]), unit, printed: printed[c] }));
  });
}

describe.each([...POSTS, sample].map((post) => [post.slug, post] as const))("the numbers of “%s”", (_, { sections, results, answer, title }) => {
  const { facts, sweeps, bars, tables } = results;

  it("are those of the results file in every sentence", () => {
    const quotes = [...`${title} ${answer} ${JSON.stringify(sections)}`.matchAll(/\{([\w.-]+):(\w+)\}/g)].map(([, name, unit]) => [name, unit as Unit] as const);
    expect(quotes.length).toBeGreaterThan(5);
    expect(quotes.flatMap(([name, unit]) => wrongWith(quoted(facts, name, unit), Number(facts[name]), unit) ?? [])).toEqual([]);
  });

  it("are those of the results file in every table", () => {
    for (const table of Object.values(tables)) expect(numbersIn(table).flatMap(({ value, unit, printed }) => wrongWith(printed, value, unit) ?? []), table.title).toEqual([]);
  });

  it("are those of the results file in every chart, and in the table that takes its place", () => {
    for (const sweep of Object.values(sweeps)) {
      const { x, y, series } = sweep;
      const points = drawingOf(sweep).lines.flatMap((line) => line.points.map(({ value, words }) => ({ value, words })));
      const measured = series.flatMap((line) => [...line.points].sort((a, b) => a.x - b.x));
      expect(points.flatMap(({ value }, i) => wrongWith(value, measured[i].y, y.unit) ?? []), sweep.title).toEqual([]);
      for (const [i, { words }] of points.entries()) {
        const across = print(measured[i].x, x.unit);
        expect(wrongWith(across, measured[i].x, x.unit), sweep.title).toBeNull();
        expect(words, sweep.title).toContain(across.replace(/ characters?$/, ""));
      }

      const cells = rowsOf(<SweepTable sweep={sweep} />).flat().filter((piece) => /^[−<>]?\d/.test(piece));
      const printed = printerFor(y.unit, measured.map((point) => point.y));
      for (const point of measured) {
        expect(wrongWith(printed(point.y), point.y, y.unit), sweep.title).toBeNull();
        expect(cells, sweep.title).toContain(printed(point.y));
      }
    }
    for (const { title, y, bars: all } of Object.values(bars)) {
      const { container, unmount } = render(<BarRows bars={{ title, y, bars: all }} />);
      const shown = within(container).getAllByRole("listitem").map((row) => row.children[1].textContent!);
      expect(all.flatMap(({ value }, i) => wrongWith(shown[i], value, y.unit) ?? []), title).toEqual([]);
      unmount();
    }
  });

  it("are the same in a table as in a sentence beside it, but for noughts at the end", () => {
    for (const table of Object.values(tables)) {
      for (const { value, unit, printed } of numbersIn(table)) expect(bare(printed), `${table.title}: ${value}`).toBe(bare(print(value, unit)));
    }
  });
});
