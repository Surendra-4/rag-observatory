import { describe, expect, it } from "vitest";
import { qrCode } from "@/lib/qr";

/**
 * Two codes as another encoder draws them: `qrcode-terminal`, which comes with npm, told the version, level M and the mask. Two
 * rows of squares stand in one line. The second has what the first is too small for: its version written on it, a second
 * column of small marks, and blocks of two lengths.
 */
const DRAWN = {
  "upi://pay?pa=someone@example&pn=Some%20One&cu=INR": `
  █▀▀▀▀▀█  ▄ ▀  ▀▄▀ █▀▀██▀  █▀▀▀▀▀█|
  █ ███ █ █▀▄▄▀ ▀▄▀ ▄  ▀▀▄  █ ███ █|
  █ ▀▀▀ █ █ ▀██ ▀▀▀  ▄▀▀▀▀  █ ▀▀▀ █|
  ▀▀▀▀▀▀▀ █▄▀▄▀ ▀ █ ▀▄█▄█▄█ ▀▀▀▀▀▀▀|
  █▄▀▀▀▀▀▄▄▄▄  █▀  █ ▀▄ ▀▄▄ █▀▀▀█ ▄|
  █▀█ ▀▀▀▄██▀▄ █▀███▄ ███ ▄  █ ▄██▄|
   ▀ █ ▀▀▄  ▄██ ▀█▀▄▄ ▀▀▀▄▀▀ ▄▀▄ ▄▄|
  █  ▄▀ ▀▀ ▄█ ▄█▄█▀ █ ▀▄█▄▀▄ █▀█▄█ |
  ▄ ▄▄█ ▀█ ▀ ▄ ▀▄▀▄▀▄▄▄ ▀▄▀█▄ ▀  █ |
  █  ▀▄▄▀█▀▄█▄  ██▄ ▀▄▄█▄ ███ █▀██ |
  ▄██ ▄▀▀▀ ▄▄▄▀▀ ▄▄ ▀▀▄▀▀▄█▀▄▄▀█ ██|
  █ ██  ▀▀██▄▄  █ ▄ ▀█▄██  ▄▀  ███ |
  ▀ ▀ ▀▀▀▀▄▀▄ ▀▄▄ ▄█▄█▄ ▀▄█▀▀▀█  ▄▄|
  █▀▀▀▀▀█ ▄▀▀▀▀▀ █ █▄▄█▄▀██ ▀ █ ▄ ▄|
  █ ███ █ █▀▀██▀██▀▄▄▀ ██▄▀▀▀██▄▄██|
  █ ▀▀▀ █ ▀ ██ █▄█▀  ▄ ██▀ ██▀▄▀█  |
  ▀▀▀▀▀▀▀ ▀▀▀ ▀▀▀▀▀▀    ▀▀▀ ▀ ▀  ▀ |`,
  "upi://pay?pa=someone.with.a.longer.name@example&pn=Someone%20With%20A%20Name%20Of%20Many%20Words%20In%20It%20To%20Fill%20The%20Code&cu=INR": `
  █▀▀▀▀▀█  ▄ █ ▀   ▄▄▀ ▄▄█▄▄ ▄ ▀█▀▄▄▄▄██▄▄█ █▀▀▀▀▀█|
  █ ███ █ █▀▄▀▄▄ ▀▄▀▄▄▀  ▀█▀█▄▀█▀▀▀ ▀██▄ █▀ █ ███ █|
  █ ▀▀▀ █ █▄██▄█▀ ██▀▄ ██▀▀▀██▀▀▀█ ▄▄ ██▄   █ ▀▀▀ █|
  ▀▀▀▀▀▀▀ █▄▀ █ █▄█ █ ▀ █ ▀ █▄█ █▄█ █ ▀▄▀ █ ▀▀▀▀▀▀▀|
  █▄▀█▀█▀ ▄█▄▀██▀█ ▄▀▀▀▄▀███▀█  ▄▄   █▀▄▀█▀ █▀█▀▀ ▄|
  ▄  ▀  ▀▄▀█▀ █  ▄    ▀█▀▄▀▄▀██▀▄█▄▀▀▀ ▀▀  █  ▄▄ ██|
  █ █▀██▀██▀ ▄▄█▄ ▄▄█▄▄ █▄█▀ ▀  ▄▀▄ ▀█▀█ ▀▀█▄ ▄▄██▀|
   ▄▀▀█ ▀ ▀██ ▀███ █ ▄█▀█▀▀▀▀█ █ ▀▀▀▀▀ ▄▀ ▄█ ▀▄  ██|
  ▀█▀█▀█▀ █▄▀▀▀▄██   ▀▀▀ ▄█▄ ▄█▄▄█ ▄ █▀▀ █▀███ █▀▀▀|
  ▄█▄▄▄▀▀█ ▄▄▄▄  █▄▄██    ▀▄▄ █▀▀▀█▀▀█ ▀▀  █▄ ▄▀ ▀▀|
   ▄▄▀█ ▀  █▄█▄ ▀▀ ▄█▄▀▄▀▀▀▄█▀ ██▄▄   ▀▄ ▄▀▀█▄▄█▀▀▀|
  ▄ █ █▀▀▀█▄▀▀▀▄  █▄█▀ ▄█▀▀▀█▄▄▀▄ ▄▀▀ ▀ ▀▄█▀▀▀█▀ ▄█|
  █ ▀ █ ▀ █▀▀  ▀█▄ █▄▄▀██ ▀ █▄ ▄█▄   █▀▄ ▀█ ▀ ██▀▀▀|
  █▄  ▀█▀███▀▄▄▀▀██▄▀▄█▄██▀▀▀▄▄▀█▀▄▀█ ▀▄█▀██▀███▀██|
  ███ ▄▀▀▀  ███▀ ▄▀▀ ▀ █ ▄▀▀▀▄▄▄█▄  ▀█▀▄▀█  █▀▀ ██ |
  ██▀▀▄ ▀▄▄▄▄ ▀  ▀▄  ▀ ██▄ ▀▄ ▀ ██▄ ▀ ▀▀▀▄▄███ ▀ ▀▀|
   ▄ █▄▄▀▀█  █▄▄▄█ ▄  ▀█▄ ▄ ▄▀  ▄▄ ▀▀█▀ ▀█  █▄▀██ ▄|
  ▀▄▄ ▄▄▀▀███▀ ▀ █▀▄ ███▄▄█▄▄█▄▄██▄▀█▄▀▀▀▀▄▀▀██▄ ▀█|
  ▄█▀ ▄ ▀█▀▀   ▄█ █▀ ▄▀▄ ▄█▄▀█▄▄█▀  ▀▄█▀ █▄ █▄▀ ▀ ▀|
   █▄▄ ▀▀  ▀█▄▀▄▄▄██▀▄█▄  ██▄ █▄▄▀▄▀█████ █▀▀ ▄  ██|
  ▀▀▀   ▀ █▄▀▀▀██▀▄██▄▀██▀▀▀█  █▄▀▄ ▀██ ▀▀█▀▀▀█▄▀▀ |
  █▀▀▀▀▀█ ▄▄▀ ▄▄▀ ███▄███ ▀ ███  ▀██▀█ ▀███ ▀ █▀ ██|
  █ ███ █ █ ▀██▄▀▄ █▄▄▄▄▀▀▀▀▀█ ██▀▄▀▀██▀ ██▀█▀█▀▄ █|
  █ ▀▀▀ █ ▀▄█▄█ ▀▄█ ▄▄█▄ █▀▀ █▀▄ ███▀▀▄ ▀▄  ▄ ▄█  ▄|
  ▀▀▀▀▀▀▀ ▀▀  ▀▀ ▀▀   ▀  ▀ ▀  ▀  ▀  ▀▀▀    ▀  ▀▀▀▀▀|`,
};

const rowsIn = (drawing: string): string[] => drawing.trimStart().split("|").slice(0, -1).map((line) => line.replace(/^\s*\n {2}/, "")).flatMap((line) => [
  Array.from(line, (at) => ("▀█".includes(at) ? "1" : "0")).join(""),
  Array.from(line, (at) => ("▄█".includes(at) ? "1" : "0")).join(""),
]);

describe("a QR code", () => {
  it.each(Object.entries(DRAWN))("is, square for square, what another encoder draws: %s", (text, drawing) => {
    const rows = qrCode(text);
    // An odd number of rows: the last line of the drawing has nothing in its lower half.
    expect(rows).toEqual(rowsIn(drawing).slice(0, rows.length));
    expect(rowsIn(drawing)).toHaveLength(rows.length + 1);
  });

  it("is as small as its text allows, and refuses one that does not fit", () => {
    const versionOf = (length: number) => (qrCode("x".repeat(length)).length - 17) / 4;
    // What each version holds at level M, from the table of the standard.
    [14, 26, 42, 62, 84, 106, 122, 152, 180].forEach((most, i) => expect(versionOf(most)).toBe(i + 1));
    [15, 27, 43, 63, 85, 107, 123, 153].forEach((more, i) => expect(versionOf(more)).toBe(i + 2));
    expect(() => qrCode("x".repeat(181))).toThrow(/too long/);
  });
});
