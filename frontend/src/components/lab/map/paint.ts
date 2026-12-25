/**
 * Draws the part of the map that has too many pieces for elements of their own: dots, links, spokes and cell centres.
 * Each kind of dot is drawn once, at the screen's own resolution, and then copied to its places.
 */

import type { Links } from "./graph";
import type { Size, Transform } from "./view";

export type DotStyle = {
  /** Colours as CSS writes them. */
  fill: string;
  line: string;
  alpha: number;
  /** Times the size of an ordinary dot. */
  size: number;
  /** One of the files' shapes instead of a disc, as a path (`SHAPES` in tints.ts). */
  shape?: string;
  /** A ring at any size; the others turn solid when there is no room for a fill and a line. */
  hollow?: boolean;
};

/** How lines look. One pixel wide or less means as thin as the screen can draw them. */
type Pen = { colour: string; alpha: number; width: number };

/** Straight lines of one kind, each x1, y1, x2, y2 in map coordinates. */
type Strokes = Pen & { ends: ArrayLike<number> };

export type Picture = {
  points: Float32Array;
  /** What the map lies on: a hairline of it keeps dots apart that touch. */
  ground: string;
  /** The dots in the order they are drawn, later ones on top, and the style of each. */
  ids: Int32Array;
  styleOf: Uint8Array;
  styles: DotStyle[];
  strokes: Strokes[];
  links: (Links & Pen) | null;
  /** From 0 to 1: how strong the dots are that are drawn here. Where a search found some, the others step back. */
  strength?: number;
  /** Dots that are not drawn here, because the page draws them over the rest: those of what was found. */
  lifted?: ReadonlySet<number>;
  /** x and y of each cell centre, and how it looks. `size` is times that of an ordinary one. */
  centres: Array<{ at: number[]; fill: string; line: string; size: number }>;
};

export type Camera = {
  /** What is drawn on, in CSS pixels. */
  size: Size;
  transform: Transform;
  /** How large to draw a dot, and the centre of a cell, in CSS pixels. */
  radius: number;
  centre: number;
  /** At most so many links. */
  links: number;
  /** Device pixels per CSS pixel. */
  density: number;
  /** From 0 to 1: how far the lines have grown out from the centres, right after an index is switched on. */
  grown: number;
};

/** Says whether the dots could be drawn: a browser out of memory for canvases gives none for them. */
type Painter = (context: CanvasRenderingContext2D, picture: Picture, camera: Camera) => boolean;

/** Every style of dot side by side on one small canvas: copies from a single source are what a graphics card does fastest. */
type Sheet = { canvas: HTMLCanvasElement; cuts: Array<{ x: number; side: number }>; drawn: boolean };

export function createPainter(): Painter {
  const sheets = new Map<string, Sheet>();

  function sheetFor({ styles, ground, strength = 1 }: Picture, radius: number, density: number): Sheet {
    const r = Math.round(radius * density * 4) / 4;
    const key = [ground, r, density, strength, ...styles.map(({ fill, line, alpha, size, hollow, shape }) => [fill, line, alpha, size, hollow, shape].join())].join("|");
    let sheet = sheets.get(key);
    if (!sheet) {
      if (sheets.size > 40) sheets.clear();
      sheet = drawSheet(styles, ground, r, density, strength);
      if (sheet.drawn) sheets.set(key, sheet); // else the next drawing tries again
    }
    return sheet;
  }

  return (context, picture, camera) => {
    const { size, transform, radius, density } = camera;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    context.setTransform(density, 0, 0, density, 0, 0);
    if (picture.links) drawLinks(context, picture.points, picture.links, camera);
    for (const strokes of picture.strokes) drawStrokes(context, strokes, camera);

    context.setTransform(1, 0, 0, 1, 0, 0);
    const { canvas, cuts, drawn } = sheetFor(picture, radius, density);
    const { points, ids, styleOf, lifted } = picture;
    for (let i = 0; i < ids.length; i++) {
      if (lifted?.has(ids[i])) continue;
      const { x: from, side } = cuts[styleOf[i]];
      const half = side / 2;
      const x = Math.round((points[2 * ids[i]] * transform.scale + transform.left) * density);
      const y = Math.round((transform.top - points[2 * ids[i] + 1] * transform.scale) * density);
      if (x < -half || y < -half || x > size.width * density + half || y > size.height * density + half) continue;
      context.drawImage(canvas, from, 0, side, side, x - half, y - half, side, side);
    }

    context.setTransform(density, 0, 0, density, 0, 0);
    for (const { at, fill, line, size } of picture.centres) {
      const half = camera.centre * size;
      context.lineWidth = Math.min(0.4 * half, 2);
      context.beginPath();
      for (let i = 0; i < at.length; i += 2) {
        const x = at[i] * transform.scale + transform.left;
        const y = transform.top - at[i + 1] * transform.scale;
        context.moveTo(x, y - half);
        context.lineTo(x + half, y);
        context.lineTo(x, y + half);
        context.lineTo(x - half, y);
        context.closePath();
      }
      context.lineJoin = "round";
      context.strokeStyle = line;
      context.fillStyle = fill;
      context.stroke();
      context.fill();
    }
    return drawn;
  };
}

/** `r` is the radius of an ordinary dot in device pixels. */
function drawSheet(styles: DotStyle[], ground: string, r: number, density: number, strength: number): Sheet {
  const gap = 0.75 * density;
  let width = 0;
  const cuts = styles.map(({ size }) => {
    const cut = { x: width, side: 2 * (Math.ceil(r * size + gap) + 1) };
    width += cut.side;
    return cut;
  });
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.max(...cuts.map(({ side }) => side));
  const pen = canvas.getContext("2d");
  if (!pen) return { canvas, cuts, drawn: false };
  styles.forEach((style, i) => {
    const { x, side } = cuts[i];
    const disc = (radius: number, colour: string) => {
      pen.fillStyle = colour;
      pen.beginPath();
      pen.arc(x + side / 2, side / 2, radius, 0, 2 * Math.PI);
      pen.fill();
    };
    pen.save();
    pen.beginPath();
    pen.rect(x, 0, side, side);
    pen.clip();
    const own = r * style.size;
    // Too small to be made out, a shape is a disc like the others.
    if (style.shape && own / density >= 3 && typeof Path2D !== "undefined") {
      drawShape(pen, style, new Path2D(style.shape), { x: x + side / 2, y: side / 2, radius: own, gap, ground });
    } else {
      disc(own + gap, ground);
      disc(own, style.line);
      pen.globalAlpha = style.hollow ? 1 : Math.min(Math.max((own / density - 3.4) / 1.2, 0), 1);
      disc(own - Math.min(1.25 * density, own * 0.5), style.fill);
    }
    // The dot is faded as a whole: faded piece by piece, its fill would let the line shine through.
    pen.globalCompositeOperation = "destination-in";
    pen.globalAlpha = style.alpha * strength;
    pen.fillRect(x, 0, side, side);
    pen.restore();
  });
  return { canvas, cuts, drawn: true };
}

/** One of the files' shapes, as large as a disc with this radius would be, on a hairline of the ground. A hollow one is an outline. */
function drawShape(pen: CanvasRenderingContext2D, { fill, line, hollow }: DotStyle, path: Path2D, { x, y, radius, gap, ground }: { x: number; y: number; radius: number; gap: number; ground: string }): void {
  const scale = radius / 7;
  pen.save();
  pen.translate(x, y);
  pen.scale(scale, scale);
  pen.lineJoin = "round";
  const draw = (colour: string, wide: number) => {
    pen.strokeStyle = pen.fillStyle = colour;
    pen.lineWidth = wide;
    pen.stroke(path);
    pen.fill(path, "evenodd");
  };
  draw(ground, 1.5 + (2 * gap) / scale);
  draw(line, hollow ? 3.4 : 1.5);
  if (hollow) {
    pen.fillStyle = fill;
    pen.fill(path, "evenodd");
  }
  pen.restore();
}

/** The more lines one path has, the longer each of them takes, so only a few go into each. */
const TOGETHER = 16;

/** Lines given as x1, y1, x2, y2 on the canvas. */
function drawLines(context: CanvasRenderingContext2D, lines: number[], { colour, alpha, width }: Pen, density: number): void {
  // One device pixel is ten times faster to draw than three, and looks much the same if it is that much stronger.
  const hair = width <= 1;
  context.lineWidth = hair ? 1 / density : width;
  context.globalAlpha = hair ? Math.min(alpha * density, 1) : alpha;
  context.strokeStyle = colour;
  for (let from = 0; from < lines.length; from += 4 * TOGETHER) {
    context.beginPath();
    for (let i = from; i < Math.min(from + 4 * TOGETHER, lines.length); i += 4) {
      context.moveTo(lines[i], lines[i + 1]);
      context.lineTo(lines[i + 2], lines[i + 3]);
    }
    context.stroke();
  }
  context.globalAlpha = 1;
}

const isOutside = (x1: number, y1: number, x2: number, y2: number, { width, height }: Size) =>
  (x1 < 0 && x2 < 0) || (y1 < 0 && y2 < 0) || (x1 > width && x2 > width) || (y1 > height && y2 > height);

function drawStrokes(context: CanvasRenderingContext2D, { ends, ...pen }: Strokes, { size, transform: { scale, left, top }, density, grown }: Camera): void {
  const lines: number[] = [];
  for (let i = 0; i < ends.length; i += 4) {
    const [x1, y1] = [ends[i] * scale + left, top - ends[i + 1] * scale];
    const [x2, y2] = [ends[i + 2] * scale + left, top - ends[i + 3] * scale];
    if (!isOutside(x1, y1, x2, y2, size)) lines.push(x1, y1, x1 + (x2 - x1) * grown, y1 + (y2 - y1) * grown);
  }
  drawLines(context, lines, pen, density);
}

/**
 * Links, the shortest of every dot first, as many full rounds as there may be of those in view: so there are more of
 * them the closer one looks, and drawing them never takes long.
 */
function drawLinks(context: CanvasRenderingContext2D, points: Float32Array, { pairs, ends, ...pen }: Links & Pen, { size, transform: { scale, left, top }, links: most, density, grown }: Camera): void {
  const lines: number[] = [];
  let from = 0;
  for (const end of ends) {
    const before = lines.length;
    for (let i = from; i < end; i += 2) {
      const x1 = points[2 * pairs[i]] * scale + left;
      const y1 = top - points[2 * pairs[i] + 1] * scale;
      const x2 = points[2 * pairs[i + 1]] * scale + left;
      const y2 = top - points[2 * pairs[i + 1] + 1] * scale;
      if (!isOutside(x1, y1, x2, y2, size)) lines.push(x1, y1, x2, y2);
    }
    if (from > 0 && lines.length / 4 > most) {
      lines.length = before;
      break;
    }
    from = end;
  }
  drawLines(context, lines, { ...pen, alpha: pen.alpha * grown }, density);
}
