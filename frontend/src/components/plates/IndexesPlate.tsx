import { arc, hatch, joined, line, polygon, type Colour, type Mark, type Point } from "./pen";
import { Plate } from "./Plate";
import { quad, ruled, view, type Place } from "./space";

/** The cabinet, in its own measure: four drawers across, three down, on a plinth. */
const WIDTH = 232;
const HEIGHT = 156;
const DEPTH = 96;
const COLUMNS = 4;
const ROWS = 3;
const FRAME = 7;
const OPEN = { column: 1, row: 1, out: 92 };

const place = view(-25, 17, 51, 160);

function draw(): Mark[] {
  const marks: Mark[] = [];
  const fill = (d: string, colour: Colour, width?: number, stroke?: Colour) => marks.push({ d, fill: colour, width, stroke });
  const lines = (d: string, width: number, stroke: Colour) => marks.push({ d, width, stroke });
  const face = (at: Place, x0: number, x1: number, y0: number, y1: number, z: number) => quad(at, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);

  /** A block standing free: its front, its right side in shade, its top. */
  const block = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, shade: number, width = 1.1) => {
    const side = quad(place, [x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]);
    fill(polygon(side), "wash", width);
    lines(ruled(side, shade), 0.7, "shade");
    fill(polygon(quad(place, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1])), "paper", width);
    fill(polygon(face(place, x0, x1, y0, y1, z1)), "paper", width);
  };

  /* What the cabinet throws on the floor, then plinth, body and top. */
  lines(ruled(quad(place, [WIDTH + 4, -12, -4], [WIDTH + 34, -12, -4], [WIDTH + 26, -12, DEPTH - 14], [WIDTH + 4, -12, DEPTH + 2]), 20), 0.7, "shade");
  block(-3, WIDTH + 3, -12, 0, -2, DEPTH + 3, 4, 1.2);
  block(0, WIDTH, 0, HEIGHT, 0, DEPTH, 44, 1.2);
  block(-5, WIDTH + 5, HEIGHT, HEIGHT + 7, -3, DEPTH + 6, 3, 1.2);
  lines(ruled(face(place, 0, WIDTH, HEIGHT - 5, HEIGHT, DEPTH), 3) + ruled(face(place, -3, WIDTH + 3, -11, -5, DEPTH + 3), 3), 0.7, "shade");

  const across = (WIDTH - FRAME * (COLUMNS + 1)) / COLUMNS;
  const down = (HEIGHT - FRAME * (ROWS + 1)) / ROWS;
  const corner = (column: number, row: number): Point => [FRAME + column * (across + FRAME), HEIGHT - (row + 1) * (down + FRAME)];

  /** The front of a drawer: a bevel, a frame with its label, a knob. */
  const front = (x: number, y: number, z: number) => {
    fill(polygon(face(place, x, x + across, y, y + down, z)), "wash", 1.1, "line");
    lines(polygon(face(place, x + 3, x + across - 3, y + 3, y + down - 3, z)), 0.6, "line");
    const [middle, label] = [x + across / 2, y + down - 9];
    fill(polygon(face(place, middle - 13, middle + 13, label - 12, label, z)), "paper", 1);
    lines(line(...place(middle - 9, label - 4, z), ...place(middle + 9, label - 4, z)) + line(...place(middle - 9, label - 7.5, z), ...place(middle + 3, label - 7.5, z)), 0.9, "line");
    const knob = (r: number, z1: number) => `${arc((t) => place(middle + r * Math.cos(t), y + 10 + r * Math.sin(t), z1), 0, 2 * Math.PI, true, 1.6)}Z`;
    fill([0, 3, 6].map((step) => knob(3, z + step)).join(""), "cloth");
    lines(knob(2.9, z + 6), 0.8, "foil");
  };

  for (let row = 0; row < ROWS; row++)
    for (let column = 0; column < COLUMNS; column++) {
      const [x, y] = corner(column, row);
      if (column === OPEN.column && row === OPEN.row) fill(polygon(face(place, x, x + across, y, y + down, DEPTH)), "lens", 1.1, "line");
      else front(x, y, DEPTH);
    }

  /* The open drawer: its far side inside, the cards from the back to the front, its near side, its front. */
  const [x, y] = corner(OPEN.column, OPEN.row);
  const [z0, z1] = [DEPTH, DEPTH + OPEN.out];
  const rim = y + down * 0.62;
  /* On the drawers below lies its shadow. */
  const throws = [[x + across, y + down - 4], [x + across + 17, y + down - 17], [x + across + 17, y - 15], [x + 17, y - 15], [x, y]] as const;
  lines(hatch(throws.map(([u, v]) => place(u, v, DEPTH)), 3, 48), 0.7, "shade");
  fill(polygon(quad(place, [x + 2, rim, z0], [x + 2, rim, z1], [x + 2, y, z1], [x + 2, y, z0])), "wash", 1);
  fill(polygon(quad(place, [x, y + 2, z0], [x + across, y + 2, z0], [x + across, y + 2, z1], [x, y + 2, z1])), "wash");
  const CARDS = 17;
  for (let i = 0; i < CARDS; i++) {
    const z = z0 + 4 + (i * (OPEN.out - 14)) / (CARDS - 1);
    const guide = i % 6 === 2;
    const raised = i === 11 ? 17 : 0;
    const head = y + down - 3 + raised;
    fill(polygon(face(place, x + 4, x + across - 4, y + 3, head, z)), guide ? "wash" : "paper", 0.9, "line");
    if (guide) {
      const tab = x + 6 + (((i - 2) / 6) % 3) * 12;
      fill(polygon(quad(place, [tab, head, z], [tab + 12, head, z], [tab + 10.5, head + 6, z], [tab + 1.5, head + 6, z])), "cloth", 0.9, "line");
    }
    if (raised) lines([5, 9, 13].map((drop, k) => line(...place(x + 9, head - drop, z), ...place(x + across - (k === 2 ? 20 : 9), head - drop, z))).join(""), 0.8, "line");
  }
  const near = quad(place, [x + across, rim, z1], [x + across, rim, z0], [x + across, y, z0], [x + across, y, z1]);
  fill(polygon(near), "wash", 1.1);
  lines(ruled(near, 8), 0.7, "shade");
  front(x, y, z1);
  return joined(marks);
}

const marks = draw();

/** A card-catalogue cabinet with one drawer open and its cards showing. */
export function IndexesPlate({ className }: { className?: string }) {
  return <Plate width={302} height={232} marks={marks} className={className} />;
}
