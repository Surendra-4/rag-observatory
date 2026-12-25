/**
 * How files are told apart: by the shape of their dots, by whether it is filled or an outline, and by a tone of ink that goes
 * with it. A map has no colour but coral, which belongs to the question and to what it found. Cells have the tones and no shape.
 */

/** The tones of ink, as the page's CSS calls them: solid, mid and pale. Each reaches 3:1 against the page in both themes. */
export const TONES = ["--ink", "--fg-muted", "--border-strong"] as const;
const [SOLID, MID, PALE] = [0, 1, 2];

/** Filled with its tone, or an outline. */
export type Fill = "full" | "none";
/** `shape` and `tone` are places in `SHAPES` and `TONES`. */
export type Look = { shape: number; tone: number; fill: Fill };

/**
 * The shapes around 0,0, the plainest first. They are for a line 1.5 wide around them, which rounds their corners. With that
 * each is about as large as a disc with a radius of 7.
 */
export const SHAPES: readonly string[] = [
  "M-6 0a6 6 0 1 0 12 0a6 6 0 1 0-12 0Z", // a disc
  "M0-6.8 6.9 5.2H-6.9Z", // a triangle
  "M-5-5H5V5H-5Z", // a square
  "M0-7.1 7.1 0 0 7.1-7.1 0Z", // a diamond
  "M-1.7-6.7H1.7V-1.7H6.7V1.7H1.7V6.7H-1.7V1.7H-6.7V-1.7H-1.7Z", // a plus
  "M0 6.8 6.9-5.2H-6.9Z", // a triangle on its head
  "M0-2.4 3.5-5.9 5.9-3.5 2.4 0 5.9 3.5 3.5 5.9 0 2.4-3.5 5.9-5.9 3.5-2.4 0-5.9-3.5-3.5-5.9Z", // a cross
  "M-6.8 3.4A6.8 6.8 0 0 1 6.8 3.4Z", // a dome
];

/** How each shape is drawn for the first file that has it. Two shapes that are alike when small are never drawn alike, and the first four files differ the most. */
const FIRST: ReadonlyArray<Omit<Look, "shape">> = [
  { tone: SOLID, fill: "full" },
  { tone: SOLID, fill: "none" },
  { tone: PALE, fill: "full" },
  { tone: MID, fill: "full" },
  { tone: SOLID, fill: "full" },
  { tone: PALE, fill: "full" },
  { tone: MID, fill: "none" },
  { tone: MID, fill: "full" },
];

/** So many files each have a look of their own; after them the looks begin again. */
export const LOOKS = 2 * SHAPES.length * TONES.length;

/**
 * A look for every file on the map, in their order: the first eight each have a shape of their own, and eight more have the same
 * shapes with outlines and fills changed over. So sixteen can be told apart whatever their tones, and the tone tells more of them apart.
 */
export const looksFor = (names: ReadonlyArray<string | null>): Look[] =>
  names.map((_, i) => {
    const shape = i % SHAPES.length;
    const round = Math.floor(i / SHAPES.length);
    const { tone, fill } = FIRST[shape];
    return { shape, tone: (tone + (round >> 1)) % TONES.length, fill: round % 2 ? (fill === "full" ? "none" : "full") : fill };
  });
