/** What to draw for each way of looking at the map: by file, by an index's cells, as an index's graph. */

import { MOST_CENTRES, type Cells } from "./cells";
import type { Links, Walk } from "./graph";
import type { Graph } from "./inside";
import type { DotStyle, Picture } from "./paint";
import { LOOKS, SHAPES, TONES, type Fill, type Look } from "./tints";
import type { Palette } from "./usePalette";

type Ground = {
  points: Float32Array;
  /** The dots to draw, in the order to draw them. */
  ids: Int32Array;
  palette: Palette;
};

/** Which way of drawing each dot gets, those with a higher `layer` on top of the others. */
function dots({ points, ids, palette }: Ground, styles: DotStyle[], styleFor: (id: number) => number, layer: (style: number) => number): Pick<Picture, "points" | "ground" | "ids" | "styleOf" | "styles"> {
  const drawn = new Uint8Array(ids.length);
  const order = new Int32Array(ids.length);
  const styleOf = new Uint8Array(ids.length);
  const layers = [...new Set(styles.map((_, style) => layer(style)))].sort((a, b) => a - b);
  for (let i = 0; i < ids.length; i++) drawn[i] = styleFor(ids[i]);
  let at = 0;
  for (const level of layers) {
    for (let i = 0; i < ids.length; i++) {
      if (layer(drawn[i]) !== level) continue;
      order[at] = ids[i];
      styleOf[at++] = drawn[i];
    }
  }
  return { points, ground: palette.page, ids: order, styleOf, styles };
}

function inked({ tones, page }: Palette, tone: number, fill: Fill = "full"): DotStyle {
  return { fill: fill === "none" ? page : tones[tone], line: tones[tone], alpha: 1, size: 1, hollow: fill === "none" };
}

/** Kept in sight, but out of the way: what a filter left out. */
const faded = (palette: Palette): DotStyle => ({ fill: palette.sunken, line: palette.strong, alpha: 0.38, size: 0.85 });

/** Passed over by a search: a grey ring that stands out from the ground in both themes, beside what it opened. */
const skipped = (palette: Palette): DotStyle => ({ fill: palette.page, line: palette.strong, alpha: 1, size: 0.85, hollow: true });

/** Made-up vectors belong to no file. */
const plain = (palette: Palette): DotStyle => ({ fill: palette.strong, line: palette.strong, alpha: 1, size: 0.85 });

/**
 * Dots in the look of their file. `groupOf` is null for made-up vectors; `picked` names the files that are not faded, none
 * meaning all. With something `found`, the other dots are the ground it stands out from.
 */
export function filesPicture(ground: Ground, groupOf: Uint16Array | null, looks: Look[], picked: ReadonlySet<number>, found = false): Picture {
  const { palette } = ground;
  const styles = [
    ...looks.slice(0, LOOKS).map(({ shape, tone, fill }) => ({ ...inked(palette, tone, fill), shape: SHAPES[shape] })),
    plain(palette),
    faded(palette),
  ];
  const [PLAIN, FADED] = [styles.length - 2, styles.length - 1];
  const styleFor = (id: number) => {
    if (!groupOf) return PLAIN;
    const file = groupOf[id];
    return picked.size && !picked.has(file) ? FADED : file % LOOKS;
  };
  return { ...dots(ground, styles, styleFor, (style) => (style === FADED ? 0 : 1)), strength: found ? 0.7 : 0.9, strokes: [], links: null, centres: [] };
}

/**
 * Dots in the tone of their cell, each tied to the centre of its cell. With a search, the cells it opened are in solid ink and
 * the rest are grey rings; `opened` holds those opened so far, null when there is no search to show.
 */
export function cellsPicture(ground: Ground, { cellOf, centres: middles, filled, tone }: Cells, opened: readonly number[] | null): Picture {
  const { points, ids, palette } = ground;
  const open = opened && new Set(opened);
  const isOpen = (cell: number) => !open || open.has(cell);
  const SHUT = TONES.length;
  const styles = [...TONES.map((_, tone) => inked(palette, tone)), skipped(palette)];
  const styleFor = (id: number) => (!open ? tone[cellOf[id]] : open.has(cellOf[id]) ? 0 : SHUT);

  const spokes: number[][] = styles.map(() => []);
  const drawnIn = new Int32Array(tone.length);
  for (const id of ids) {
    const cell = cellOf[id];
    drawnIn[cell]++;
    spokes[styleFor(id)].push(middles[2 * cell], middles[2 * cell + 1], points[2 * id], points[2 * id + 1]);
  }
  const centres: { open: number[]; closed: number[] } = { open: [], closed: [] };
  drawnIn.forEach((dots, cell) => {
    // Over a dot that is alone, a centre would only hide it. In two-part clusters, that is every second cell.
    if (dots < 2 || (filled > MOST_CENTRES && !open?.has(cell))) return;
    (isOpen(cell) ? centres.open : centres.closed).push(middles[2 * cell], middles[2 * cell + 1]);
  });
  return {
    ...dots(ground, styles, styleFor, (style) => (style === SHUT ? 0 : 1)),
    strokes: spokes.map((ends, style) => ({
      ends, colour: styles[style].line, alpha: style === SHUT ? 0.17 : open ? 0.7 : 0.45, width: 1,
    })).reverse(), // those of open cells last, on top
    links: null,
    centres: [
      { at: centres.closed, fill: palette.page, line: palette.index, size: 0.85 },
      { at: centres.open, fill: palette.index, line: palette.page, size: open ? 1.2 : 1 },
    ],
  };
}

/** How much larger a dot is for every layer it is on above the bottom one. */
const PER_LAYER = 0.35;
/** Layers beyond the fourth look the same: only a handful of dots reach them. */
const TOP = 4;

/**
 * The graph: links as faint lines, dots larger the higher the layer they reach. With a search, the dots compared
 * so far are filled and joined to the one the search came from. While it is on an upper layer, `layer` fades the dots
 * that are not on it.
 */
export function graphPicture(ground: Ground, graph: Graph, links: Links, walk: Walk | null, upTo: number, layer: number): Picture {
  const { points, palette } = ground;
  const compared = new Uint8Array(graph.levelOf.length);
  const followed: number[] = [];
  for (let step = 0; walk && step < upTo; step++) {
    const [node, from] = [walk.nodes[step], walk.from[step]];
    compared[node] = 1;
    if (from >= 0) followed.push(points[2 * from], points[2 * from + 1], points[2 * node], points[2 * node + 1]);
  }
  const styles: DotStyle[] = [];
  for (let level = 0; level <= TOP; level++) {
    const size = 1 + level * PER_LAYER;
    styles.push(
      { fill: palette.page, line: palette.strong, alpha: 0.3, size: 0.85 },
      { fill: palette.page, line: level ? palette.index : palette.strong, alpha: 1, size: level ? size : 0.85 },
      { fill: palette.index, line: palette.index, alpha: 1, size },
    );
  }
  const styleFor = (id: number) => 3 * Math.min(graph.levelOf[id], TOP) + (compared[id] ? 2 : graph.levelOf[id] < layer ? 0 : 1);
  return {
    ...dots(ground, styles, styleFor, (style) => style % 3),
    strokes: [{ ends: followed, colour: palette.index, alpha: 0.55, width: 1 }],
    links: { ...links, colour: palette.index, alpha: walk ? 0.2 : 0.3, width: 1 },
    centres: [],
  };
}
