/*
 * A QR code for a short text, as ISO/IEC 18004 describes it: the text as bytes, error correction level M (a code still reads
 * with about 15% of it spoiled), and the smallest of versions 1 to 9 that holds it, which is up to 180 characters.
 */

/** For each version from 1: how many codewords it has, how many of a block are for error correction, and how many blocks there are. */
const CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292];
const CHECKS = [10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5];

// Reed and Solomon count in a field of 256 numbers, where a product is a sum of logarithms.
const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const times = (a: number, b: number): number => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The `n` codewords that let a reader repair `data`: what is left of it after a division by (x + 1)(x + 2)(x + 4)… */
function checksOf(data: readonly number[], n: number): number[] {
  let divisor = [1];
  for (let i = 0; i < n; i++) divisor = [...divisor, 0].map((factor, k) => factor ^ times(divisor[k - 1] ?? 0, EXP[i]));
  const rest = [...data, ...Array<number>(n).fill(0)];
  data.forEach((_, at) => { const first = rest[at]; divisor.forEach((factor, k) => { rest[at + k] ^= times(factor, first); }); });
  return rest.slice(data.length);
}

/** All codewords of `bytes` in a code of this version, in the order they are drawn: the blocks take turns. */
function codewordsOf(bytes: readonly number[], version: number): number[] {
  const [blocks, checks] = [BLOCKS[version - 1], CHECKS[version - 1]];
  const room = CODEWORDS[version - 1] - blocks * checks;
  // Four bits for "bytes", eight for how many, the bytes, four for the end. What is left over is filled with two numbers in turn.
  const halves = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap((byte) => [byte >> 4, byte & 15]), 0];
  const data = Array.from({ length: room }, (_, i) => (2 * i < halves.length ? (halves[2 * i] << 4) | halves[2 * i + 1] : (i - halves.length / 2) % 2 ? 0x11 : 0xec));
  // The last blocks are one longer where the data does not divide evenly.
  const short = Math.floor(room / blocks);
  const longer = room % blocks;
  const parts = Array.from({ length: blocks }, (_, i) => {
    const from = i * short + Math.max(0, i - (blocks - longer));
    return data.slice(from, from + short + (i >= blocks - longer ? 1 : 0));
  });
  const inTurn = (lists: readonly number[][]) => Array.from({ length: Math.max(...lists.map(({ length }) => length)) }, (_, i) => lists.flatMap((list) => list.slice(i, i + 1))).flat();
  return [...inTurn(parts), ...inTurn(parts.map((part) => checksOf(part, checks)))];
}

/** `value` with `degree` more bits behind it that guard it against misreading. */
function guarded(value: number, divisor: number, degree: number): number {
  let rest = value;
  for (let i = 0; i < degree; i++) rest = (rest << 1) ^ ((rest >> (degree - 1)) * divisor);
  return (value << degree) | rest;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a code is to read: long runs, squares of one colour, what looks like a corner mark, and too much of one colour. */
function hardness(rows: readonly string[]): number {
  const lines = [...rows, ...Array.from(rows, (_, x) => rows.map((row) => row[x]).join(""))];
  let points = 0;
  for (const line of lines) {
    for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) points += run.length - 2;
    points += 40 * [...line.matchAll(/(?=00001011101|10111010000)/g)].length;
  }
  for (let y = 1; y < rows.length; y++) for (let x = 1; x < rows.length; x++) {
    if (rows[y][x] === rows[y][x - 1] && rows[y][x] === rows[y - 1][x] && rows[y][x] === rows[y - 1][x - 1]) points += 3;
  }
  const dark = rows.join("").replaceAll("0", "").length / rows.length ** 2;
  return points + 10 * Math.floor(Math.abs(dark - 0.5) * 20);
}

/** The rows of the code from the top, each a "1" for a dark square and a "0" for a light one, without the light margin that has to be around it. */
export function qrCode(text: string): string[] {
  const bytes = [...new TextEncoder().encode(text)];
  const version = CODEWORDS.findIndex((all, i) => all - BLOCKS[i] * CHECKS[i] >= bytes.length + 2) + 1;
  if (!version) throw new Error("The text is too long for a QR code of this kind");
  const size = 17 + 4 * version;
  /** What is the same in every code of this version. The rest is for the codewords. */
  const fixed: (boolean | undefined)[][] = Array.from({ length: size }, () => []);
  const fix = (x: number, y: number, dark: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) fixed[y][x] = dark; };
  /** Squares inside each other around a middle, light where the distance to it is in `light`. */
  const mark = (x: number, y: number, reach: number, light: readonly number[]) => {
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) fix(x + dx, y + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
  };
  for (let i = 0; i < size; i++) { fix(6, i, i % 2 === 0); fix(i, 6, i % 2 === 0); }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) mark(x, y, 4, [2, 4]);
  const places = version === 1 ? [] : version < 7 ? [6, size - 7] : [6, (size - 1) / 2, size - 7];
  for (const x of places) for (const y of places) if (Math.min(x, y) > 6 || (Math.max(x, y) > 6 && Math.max(x, y) < size - 7)) mark(x, y, 2, [1]);
  if (version >= 7) {
    const said = guarded(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) { const [far, near] = [size - 11 + (i % 3), Math.floor(i / 3)]; fix(far, near, !!((said >> i) & 1)); fix(near, far, !!((said >> i) & 1)); }
  }
  /** Level M and the mask, twice: around the first corner mark, and beside the two others. */
  const sayMask = (mask: number) => {
    const said = guarded(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = !!((said >> i) & 1);
      if (i < 8) { fix(8, i < 6 ? i : i + 1, dark); fix(size - 1 - i, 8, dark); }
      else { fix(i === 8 ? 7 : 14 - i, 8, dark); fix(8, size - 15 + i, dark); }
    }
    fix(8, size - 8, true);
  };
  sayMask(0); // so that its room is taken

  // Two columns at a time from the right, up and down in turn, past the upright line of the pattern at x = 6.
  const free: [x: number, y: number][] = [];
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) for (const x of [right, right - 1]) { const y = up ? size - 1 - i : i; if (fixed[y][x] === undefined) free.push([x, y]); }
  }
  const words = codewordsOf(bytes, version);
  const drawn = MASKS.map((mask, n) => {
    sayMask(n);
    const rows = fixed.map((row) => Array.from({ length: size }, (_, x) => !!row[x]));
    free.forEach(([x, y], i) => { rows[y][x] = !!(((words[i >> 3] ?? 0) >> (7 - (i & 7))) & 1) !== mask(x, y); });
    return rows.map((row) => row.map(Number).join(""));
  });
  const points = drawn.map(hardness);
  return drawn[points.indexOf(Math.min(...points))];
}
