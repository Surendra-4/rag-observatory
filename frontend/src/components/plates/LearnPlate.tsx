import { arc, box, hatch, joined, line, polygon, star, type Colour, type Mark, type Point } from "./pen";
import { Plate } from "./Plate";
import styles from "./plates.module.css";

/** The telescope is turned to the pole star, so its tube lies along its polar axis; both rise by this angle. */
const RISE = (38 * Math.PI) / 180;
const [cos, sin] = [Math.cos(RISE), Math.sin(RISE)];
/** Where the polar axis and the declination axis cross. */
const PIVOT: Point = [128, 131];
const GROUND = 232;

/** From the telescope's own frame to the plate: `u` runs along the axes to the sky, up and to the left, `v` stands on them. */
const on = (u: number, v: number): Point => [PIVOT[0] - u * cos + v * sin, PIVOT[1] - u * sin - v * cos];

/** The tube: its centre line, its radius, the lens, and the point the lens brings the light to. */
const TUBE = 37;
const RADIUS = 13;
const LENS = 77;
const FOCUS = -82;
const BEAM = 8;
const ray = (from: number, to: number, side: number) => {
  const height = (u: number) => TUBE + side * BEAM * Math.min(1, (u - FOCUS) / (LENS - FOCUS));
  return line(...on(from, height(from)), ...on(to, height(to)));
};

function draw() {
  const marks: Mark[] = [];
  const fill = (d: string, colour: Colour, width?: number, stroke?: Colour) => marks.push({ d, fill: colour, width, stroke });
  const lines = (d: string, width: number, stroke: Colour) => marks.push({ d, width, stroke });

  /** Turned parts, seen from the side: each an outline and the shade on its under side. */
  const part = (corner: (along: number, across: number) => Point) => (from: number, to: number, r: number, shade: readonly number[], colour: Colour = "paper", width = 1.1) => {
    fill(polygon([corner(from, -r), corner(to, -r), corner(to, r), corner(from, r)]), colour, width);
    lines(shade.map((k) => line(...corner(from, -r * k), ...corner(to, -r * k))).join(""), 0.7, "shade");
  };
  const lying = (v: number) => part((along, across) => on(along, v + across));
  const standing = (u: number) => part((along, across) => on(u + across, along));
  const round = [0.2, 0.44, 0.62, 0.77, 0.9];
  const thin = [0.3, 0.7];

  /* The pier: a fluted column on two steps. */
  const x = PIVOT[0] + 25;
  const cap = 166;
  fill(polygon([[x - 9, cap + 6], [x + 9, cap + 6], [x + 12, GROUND - 14], [x - 12, GROUND - 14]]), "paper", 1.2);
  lines([-0.4, 0.05, 0.32, 0.52, 0.68, 0.81, 0.92].map((k) => line(x + 9 * k, cap + 6, x + 12 * k, GROUND - 14)).join(""), 0.7, "shade");
  fill(box(x - 18, GROUND - 14, 36, 7) + box(x - 26, GROUND - 7, 52, 7) + box(x - 14, cap, 28, 6), "paper", 1.1);
  const steps = [[18, 14, 7], [26, 7, 0], [14, GROUND - cap, GROUND - cap - 6]];
  lines(steps.map(([r, from, to]) => [0.35, 0.55, 0.7, 0.81, 0.9].map((k) => line(x + r * k, GROUND - from, x + r * k, GROUND - to)).join("")).join(""), 0.7, "shade");

  /* The head: a cheek that carries the polar axis, the axis, its setting circle. */
  fill(polygon([[x - 9, cap], on(-14, -6), on(-44, -6), [x + 11, cap]]), "wash", 1.1);
  lines(hatch([[x - 9, cap], on(-14, -6), on(-44, -6), [x + 11, cap]], 2.6, 90), 0.7, "shade");
  const polar = lying(0);
  polar(-58, -6, 9.5, round);
  polar(-64, -58, 15, round);
  polar(-72, -64, 5, thin);

  /* The declination axis, with the weight that balances the tube. */
  const across = standing(0);
  across(-66, -10, 2.3, []);
  across(-56, -40, 12, [], "cloth");
  lines([-0.62, -0.42].map((k) => line(...on(-12 * k, -54), ...on(-12 * k, -42))).join(""), 0.9, "foil");
  across(-68, -65, 4, []);
  across(-12, 15, 8.5, round);
  across(13, 17, 14, round);
  fill(polygon([on(-24, 17), on(24, 17), on(24, 22), on(-24, 22)]), "cloth", 1);

  /* The tube, cut open to show the light, and the shade that holds stray light from its lens. */
  const tube = lying(TUBE);
  tube(-82, 88, RADIUS, [0.76, 0.85, 0.93], "paper", 1.2);
  tube(-86, -80, RADIUS + 1.8, round);
  tube(84, 112, RADIUS + 3.5, round, "paper", 1.2);
  tube(108, 112, RADIUS + 5, round);
  const [a, b, half] = [-62, 81, 9];
  fill(`M${line(...on(a, TUBE - half), ...on(b, TUBE - half)).slice(1)}L${line(...on(b, TUBE + half), ...on(a, TUBE + half)).slice(1)}Z`, "lens", 1.1, "line");
  const bulge = (way: number) => arc((t) => on(LENS + way * 3.4 * Math.cos(t), TUBE + 8.6 * Math.sin(t)), (-way * Math.PI) / 2, (way * Math.PI) / 2, way === 1, 1.6);
  fill(`${bulge(1)}${bulge(-1)}Z`, "wash", 0.8, "line");
  for (const u of [-18, 18]) tube(u - 3.5, u + 3.5, RADIUS + 2.4, [0.5, 0.75], "wash");

  /* The eye's end: the drawtube with its wheel, the prism, the eyepiece. */
  tube(-100, -86, 7, round);
  tube(-116, -100, 8.5, round, "cloth");
  const eyepiece = standing(-108);
  eyepiece(TUBE + 8.5, TUBE + 20, 4.5, thin);
  eyepiece(TUBE + 20, TUBE + 24, 6.2, thin);
  const [wx, wy] = on(-93, TUBE - 9);
  fill(`${arc((t) => [wx + 4.6 * Math.cos(t), wy + 4.6 * Math.sin(t)], 0, 2 * Math.PI, true, 1.6)}Z`, "wash", 1.1);
  fill(`${arc((t) => [wx + 1.4 * Math.cos(t), wy + 1.4 * Math.sin(t)], 0, 2 * Math.PI, true, 1.6)}Z`, "line");

  /* The finder, on two posts. */
  for (const u of [-34, 6]) standing(u)(TUBE + RADIUS, TUBE + RADIUS + 5, 2, []);
  const finder = lying(TUBE + RADIUS + 9);
  finder(-46, 18, 4, thin);
  finder(18, 30, 5.6, thin);
  finder(-54, -46, 2.8, []);

  lines(line(x - 62, GROUND, x + 66, GROUND), 1.6, "line");
  return joined(marks);
}

const marks = draw();
const inside = [[73, 23], [13, -13], [-23, -60]].map(([from, to]) => ray(from, to, 1) + ray(from, to, -1)).join("");
const outside = line(...on(128, TUBE + BEAM), ...on(115, TUBE + BEAM)) + line(...on(128, TUBE - BEAM), ...on(115, TUBE - BEAM)) + line(...on(-108, TUBE + 28), ...on(-108, TUBE + 46));
const shining = star(...on(145, TUBE), 13);
const others = star(18, 92, 3.6) + star(128, 16, 4.2) + star(206, 58, 3.4);

/** A telescope on its mount from the side, cut open: the light of a star, gathered by the lens and led to the eye. */
export function LearnPlate({ className }: { className?: string }) {
  return (
    <Plate width={264} height={240} marks={marks} className={className}>
      <g strokeWidth="1.3" strokeDasharray="0.1 3.6" strokeLinecap="round">
        <path d={inside} stroke="var(--plate-ray)" />
        <path d={outside} stroke="var(--plate-gold)" />
      </g>
      <path d={others} fill="var(--plate-line)" stroke="none" />
      <path className={styles.star} d={shining} fill="var(--plate-gold)" stroke="none" />
    </Plate>
  );
}
