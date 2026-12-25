import { arc, at, box, joined, line, star, type Mark, type Point } from "./pen";

/**
 * The observatory of the home page, seen straight on. Dome, slit, telescope, windows and dentils are placed on a real
 * sphere and cylinder and projected, so every spacing narrows towards the edges as it would to the eye.
 * It is reckoned once, on the server.
 */

type Vector = readonly [number, number, number];
type Curve = (t: number) => Vector;

const { sin, cos, sqrt, abs, PI } = Math;
const RAD = PI / 180;

const GROUND = 626;
const CENTRE = 1040;
/** The tower: its radius, the top of its plinth, the underside of its cornice. */
const TOWER = 196;
const PLINTH = GROUND - 18;
const CORNICE = GROUND - 206;
/** The dome: the line it springs from, its radius, where its slit looks, how high the telescope points. */
const SPRING = CORNICE - 46;
const DOME = 192;
const BEARING = 44;
const HEIGHT = 51;

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

export function drawObservatory() {
  const random = randomFrom(7);
  const marks: Mark[] = [];
  const draw = (d: string, width = 1, stroke?: Mark["stroke"]) => marks.push({ d, width, stroke });
  const fill = (d: string, colour: string, width?: number, stroke?: Mark["stroke"]) => marks.push({ d, fill: colour, width, stroke });
  const block = (x: number, y: number, w: number, h: number, colour = "paper", width = 1.1) => fill(box(x, y, w, h), colour, width);

  /** Upright lines whose spacing follows the tone: 0 is light, 1 is dark. */
  const upright = (x0: number, x1: number, y0: number, y1: number, tone: (x: number) => number, min: number, max: number, width: number) => {
    let d = "";
    for (let x = x0; x < x1; ) {
      const t = tone(x);
      if (t > 0.04) d += line(x, y0, x, y1);
      x += t > 0.04 ? min + (max - min) * (1 - t) ** 2 : 3;
    }
    draw(d, width, "shade");
  };
  const level = (x0: number, x1: number, y0: number, y1: number, gap: number, width: number) => {
    let d = "";
    for (let y = y0; y <= y1; y += gap) d += line(x0, y, x1, y);
    draw(d, width, "shade");
  };

  /** Windows: a stone surround, dark glass, pale glazing bars and a sill. `arch` is the height of a round head. */
  const windows = (list: readonly { x: number; w: number; y: number; h: number; arch: number }[]) => {
    const parts = ["", "", "", ""];
    for (const { x, w, y, h, arch } of list) {
      const x0 = x - w / 2;
      const rim = Math.max(1.6, w * 0.16);
      const outline = (m: number) =>
        arch
          ? `M${at(x0 - m)} ${at(y + h)}V${at(y + arch)}A${at(w / 2 + m)} ${at(arch + m)} 0 0 1 ${at(x0 + w + m)} ${at(y + arch)}V${at(y + h)}Z`
          : box(x0 - m, y - m, w + 2 * m, h + m);
      parts[0] += outline(rim);
      parts[1] += outline(0);
      if (w > 7) parts[2] += line(x, y, x, y + h);
      const rows = 3;
      for (let i = arch ? 0 : 1; i < rows; i++) {
        const bar = y + arch + ((h - arch) * i) / rows;
        parts[2] += line(x0, bar, x0 + w, bar);
      }
      parts[3] += box(x0 - rim - 1.6, y + h, w + 2 * rim + 3.2, 3.6);
    }
    fill(parts[0], "paper", 1);
    fill(parts[1], "glass");
    draw(parts[2], 1.1, "pane");
    fill(parts[3], "paper", 1);
  };

  const wing = (x0: number, x1: number, height: number, bays: number) => {
    const y = GROUND - height;
    const pitch = (x1 - x0) / bays;
    block(x0, y, x1 - x0, height);
    block(x0 - 3, y - 7, x1 - x0 + 6, 7);
    draw(line(x0, y + 5, x1, y + 5) + line(x0, y + 15, x1, y + 15), 0.8);
    level(x0, x1, y + 16.5, y + 22, 1.9, 0.7);
    block(x0 - 3, GROUND - 13, x1 - x0 + 6, 13);
    level(x0 - 3, x1 + 3, GROUND - 9, GROUND - 3, 3, 0.55);
    windows(Array.from({ length: bays }, (_, i) => ({ x: x0 + pitch * (i + 0.5), w: 19, y: y + 34, h: height - 60, arch: 0 })));
    let piers = "";
    let flutes = "";
    for (let i = 0; i <= bays; i++) {
      const x = x0 + pitch * i + (i === 0 ? 5 : i === bays ? -5 : 0);
      piers += box(x - 5, y + 15, 10, height - 28);
      flutes += line(x + 2.6, y + 17, x + 2.6, GROUND - 13) + line(x + 0.6, y + 17, x + 0.6, GROUND - 13);
    }
    fill(piers, "paper", 0.9);
    draw(flutes, 0.7, "shade");
  };

  wing(104, 850, 106, 11);
  wing(1232, 1336, 106, 2);

  /* The small dome over the end pavilion. */
  {
    const [x, base, r] = [1300, GROUND - 113, 30];
    block(x - r - 3, base - 15, 2 * r + 6, 15);
    let d = "";
    for (let a = -84; a <= 84; a += 12) d += line(x + (r + 2) * sin(a * RAD), base - 12, x + (r + 2) * sin(a * RAD), base);
    draw(d, 0.7);
    fill(`M${x - r} ${base - 15}A${r} ${r} 0 0 1 ${x + r} ${base - 15}Z`, "cap", 1.2);
    d = "";
    for (let a = -75; a <= 75; a += 15) {
      const s = sin(a * RAD) * r;
      d += `M${at(x + s)} ${base - 15}A${at(abs(s) || 0.1)} ${r} 0 0 ${s < 0 ? 1 : 0} ${x} ${base - 15 - r}`;
    }
    draw(d, 0.7);
    d = "";
    for (let a = 22; a <= 88; a += 4) {
      const s = sin(a * RAD) * r;
      d += `M${at(x + s)} ${base - 15}A${at(s)} ${r} 0 0 0 ${at(x + s * 0.35)} ${at(base - 15 - r * 0.93)}`;
    }
    draw(d, 0.65, "shade");
  }

  /* The tower. Light comes from the upper left. */
  const round = (a: number) => CENTRE + TOWER * sin(a * RAD);
  block(CENTRE - TOWER, CORNICE, 2 * TOWER, PLINTH - CORNICE, "wall", 1.3);
  const tone = (x: number) => {
    const a = Math.asin(Math.max(-1, Math.min(1, (x - CENTRE) / TOWER))) / RAD;
    return a > 18 ? Math.min(1, (a - 18) / 62) : a < -66 ? (-a - 66) / 40 : 0;
  };
  upright(CENTRE - TOWER + 2, CENTRE + TOWER - 1, CORNICE + 2, PLINTH, tone, 2.5, 13, 0.85);
  let d = "";
  for (let y = CORNICE + 12; y < PLINTH; y += 3.4) d += line(round(50 + random() * 9), y, CENTRE + TOWER, y);
  draw(d, 0.7, "shade");
  block(CENTRE - TOWER - 2, GROUND - 62, 2 * TOWER + 4, 6, "paper", 1);
  windows([-73, -47, 47, 73].map((a) => ({ x: round(a), w: 34 * cos(a * RAD), y: CORNICE + 38, h: 88, arch: 17 * cos(a * RAD) })));

  {
    let [shafts, collars, flutes] = ["", "", ""];
    for (const a of [-61, -33, 33, 61]) {
      const [w, x] = [15 * cos(a * RAD) + 1.5, round(a)];
      shafts += box(x - w / 2, CORNICE + 2, w, PLINTH - CORNICE - 2);
      collars += box(x - w / 2 - 1.6, CORNICE + 12, w + 3.2, 5);
      for (const part of a < 0 ? [0.28] : w > 9 ? [-0.12, 0.1, 0.3] : [0.1, 0.3]) flutes += line(x + w * part, CORNICE + 17, x + w * part, PLINTH);
    }
    fill(shafts, "paper", 1);
    fill(collars, "paper", 0.9);
    draw(flutes, 0.8, "shade");
  }

  /* Plinth, entablature with its dentils, and the walk around the dome. */
  const edge = (x: number) => (x - CENTRE - 60) / 150;
  block(CENTRE - TOWER - 6, PLINTH, 2 * TOWER + 12, 18, "paper", 1.3);
  level(CENTRE - TOWER - 6, CENTRE + TOWER + 6, PLINTH + 6, PLINTH + 13, 6, 0.6);
  upright(CENTRE + 80, CENTRE + TOWER + 6, PLINTH, PLINTH + 18, edge, 3, 10, 0.7);
  level(CENTRE - TOWER, CENTRE + TOWER, CORNICE + 1.5, CORNICE + 9, 2, 0.8);
  block(CENTRE - TOWER - 3, CORNICE - 12, 2 * TOWER + 6, 12);
  block(CENTRE - TOWER - 5, CORNICE - 18.5, 2 * TOWER + 10, 6.5, "paper", 0.9);
  d = "";
  for (let a = -86; a <= 86; a += 3.4) {
    const w = 6.4 * cos(a * RAD);
    if (w > 0.9) d += box(CENTRE + (TOWER + 4) * sin(a * RAD) - w / 2, CORNICE - 18, w, 5.5);
  }
  fill(d, "line");
  block(CENTRE - TOWER - 12, CORNICE - 26, 2 * TOWER + 24, 7.5, "paper", 1.2);
  upright(CENTRE + 70, CENTRE + TOWER + 12, CORNICE - 26, CORNICE - 18.5, edge, 2.6, 9, 0.7);
  block(CENTRE - DOME - 4, SPRING, 2 * DOME + 8, 20, "wash", 1.2);
  d = "";
  for (let a = -88; a <= 88; a += 2.6) d += line(CENTRE + (TOWER + 10) * sin(a * RAD), CORNICE - 26, CENTRE + (TOWER + 10) * sin(a * RAD), CORNICE - 42);
  draw(d, 0.75);
  draw(line(CENTRE - TOWER - 10, CORNICE - 42.5, CENTRE + TOWER + 10, CORNICE - 42.5), 1.5);
  draw(line(CENTRE - TOWER - 10, CORNICE - 37, CENTRE + TOWER + 10, CORNICE - 37), 0.7);

  /* The dome. */
  const outline = `M${CENTRE - DOME} ${SPRING}A${DOME} ${DOME} 0 0 1 ${CENTRE + DOME} ${SPRING}Z`;
  fill(outline, "dome");
  const seen = ([x, y]: Vector): Point => [CENTRE + DOME * x, SPRING - DOME * y];
  const light: Vector = [-0.62, 0.56, 0.55];
  const strength = sqrt(light.reduce((sum, v) => sum + v * v, 0));
  /** 0 where the light falls straight on it, 1.15 where it is turned away. */
  const shade = ([x, y, z]: Vector) => 1 - Math.max(-0.15, (x * light[0] + y * light[1] + z * light[2]) / strength);
  /** The slit: the direction across it, the direction it opens to, half its width. */
  const across: Vector = [cos(BEARING * RAD), 0, sin(BEARING * RAD)];
  const ahead: Vector = [-sin(BEARING * RAD), 0, cos(BEARING * RAD)];
  const HALF = 0.158;
  const inSlit = ([x, y, z]: Vector, margin: number) =>
    abs(x * across[0] + z * across[2]) < HALF + margin && (y > 0.985 || x * ahead[0] + z * ahead[2] > 0) && y > 0.1 - margin;

  /** A curve on the dome wherever it can be seen, is dark enough and is clear of the shutter. */
  const curve = (on: Curve, t0: number, t1: number, darker: number, uneven: number) => {
    const steps = 150;
    const angle = (i: number) => t0 + ((t1 - t0) * i) / steps;
    const threshold = darker - (random() - 0.5) * uneven;
    const runs: [number, number][] = [];
    let count = 0;
    for (let i = 0; i <= steps; i++) {
      const p = on(angle(i));
      if (!(p[2] > -0.004 && p[1] >= -0.001 && !inSlit(p, 0.034) && shade(p) > threshold)) continue;
      count++;
      const last = runs.at(-1);
      if (last?.[1] === i - 1) last[1] = i;
      else runs.push([i, i]);
    }
    if (uneven && count < 24) return "";
    return runs.filter(([from, to]) => to > from).map(([from, to]) => arc((t) => seen(on(t)), angle(from), angle(to))).join("");
  };
  const meridian = (a: number): Curve => (t) => [sin(a * RAD) * cos(t), sin(t), cos(a * RAD) * cos(t)];
  const leaning = (on: Curve, degrees: number): Curve => (t) => {
    const [x, y, z] = on(t);
    const [c, s] = [cos(degrees * RAD), sin(degrees * RAD)];
    return [x * c - y * s, x * s + y * c, z];
  };

  /* Copper sheets: ribs every 11.25 degrees counted from the slit, and four seams. */
  d = "";
  for (let k = 0; k < 32; k++) {
    const a = (BEARING + 5.6 + k * 11.25) * RAD;
    d += curve((t) => [-sin(a) * cos(t), sin(t), cos(a) * cos(t)], 0, 1.52, -9, 0);
  }
  draw(d);
  d = "";
  for (const e of [17, 35, 53, 70]) d += curve((t) => [cos(e * RAD) * sin(t), sin(e * RAD), cos(e * RAD) * cos(t)], -PI / 2, PI / 2, -9, 0);
  draw(d, 0.55);

  /* Shade: finer meridians, then arcs crossing them, turning with the form, then the deepest edge. */
  const shading = (a0: number, step: number, t0: number, t1: number, darker: number, uneven: number, width: number, lean = 0) => {
    let path = "";
    for (let a = a0; a <= 90; a += step) path += curve(lean ? leaning(meridian(a), lean) : meridian(a), t0, t1, darker, uneven);
    draw(path, width, "shade");
  };
  shading(-90, 3.4, 0, 1.36, 0.44, 0.05, 0.42);
  shading(-88.3, 1.7, 0, 1.36, 0.58, 0.05, 0.68);
  shading(-90, 1.9, -1.4, 1.4, 0.74, 0.08, 0.7, -52);
  shading(-90, 1.9, -1.4, 1.4, 1.0, 0.05, 0.65, 52);

  /* The slit, from its foot to where it goes over the top of the dome. */
  const slit = (margin: number) => {
    const foot = (6 - margin * 60) * RAD;
    const side = (s: number): Curve => (t) => {
      const r = sqrt(1 - s * s);
      return [s * across[0] + r * cos(t) * ahead[0], r * sin(t), s * across[2] + r * cos(t) * ahead[2]];
    };
    const top = (s: number) => Math.acos((-s * across[2]) / (sqrt(1 - s * s) * ahead[2]));
    const [left, right] = [-HALF - margin, HALF + margin];
    const on = (s: number) => (t: number) => seen(side(s)(t));
    const [x, y] = on(right)(top(right));
    return `${arc(on(left), foot, top(left))}A${DOME} ${DOME} 0 0 1 ${at(x)} ${at(y)}${arc(on(right), top(right), foot, false)}Z`;
  };
  fill(slit(0.034), "paper", 1.2);
  const opening = slit(0);
  marks.push({ d: opening, fill: "deep", width: 1.1, stroke: "glass" });
  draw(outline.replace("Z", ""), 1.6);

  /* The telescope lies along its axis, clipped by the shutter until it clears the dome. It leans towards the reader,
     so each rim shows its near half and the far end its whole face. */
  const axis: Point = [-sin(BEARING * RAD) * cos(HEIGHT * RAD), sin(HEIGHT * RAD)];
  const length = Math.hypot(...axis);
  const turn = sqrt(1 - length * length);
  const along = (t: number) => t * DOME * length;
  const tube = (from: number, to: number, r: number): Mark[] => {
    const [e, x0, x1] = [r * turn, along(from), along(to)];
    let sides = "";
    for (const k of [0.34, 0.5, 0.63, 0.74, 0.83, 0.91]) sides += line(x0 - e * sqrt(1 - k * k), r * k, x1 - e * sqrt(1 - k * k), r * k);
    return [
      { d: `M${at(x0)} ${-r}L${at(x1)} ${-r}V${r}L${at(x0)} ${r}A${at(e)} ${r} 0 0 1 ${at(x0)} ${-r}Z`, fill: "paper", width: 1.2 },
      { d: sides, width: 0.8, stroke: "shade" },
      { d: ellipse(x1, 0, e, r), fill: "paper", width: 1.2 },
    ];
  };
  const mouth = along(1.62);
  const telescope: Mark[] = [
    ...tube(1.0, 1.2, 15),
    ...tube(1.2, 1.235, 18),
    ...tube(1.235, 1.48, 15.5),
    ...tube(1.48, 1.62, 19.5),
    { d: ellipse(mouth, 0, 14.5 * turn, 14.5), fill: "lens" },
    { d: arc((t) => [mouth + 10 * turn * cos(t), 10 * sin(t)], -1.3, 0.2), width: 1.3, stroke: "glint" },
  ];

  const building = marks.splice(0);

  /* The portico. */
  {
    const w = 132;
    const x0 = CENTRE - w / 2;
    const [top, capital, base] = [GROUND - 128, GROUND - 112, GROUND - 20];
    let shadow = "";
    for (let i = 0; i < 9; i++) shadow += line(CENTRE + w / 2 - 2 + i * 2.7, top + 4 + i * 2.2, CENTRE + w / 2 - 2 + i * 2.7, PLINTH);
    draw(shadow, 0.85, "shade");
    block(x0 + 10, capital, w - 20, base - capital, "paper", 1);
    level(x0 + 10, x0 + w - 10, capital + 2, base, 2.6, 0.75);
    fill(`M${CENTRE - 13} ${base}V${capital + 30}H${CENTRE + 13}V${base}Z`, "glass", 3, "pane");
    draw(line(CENTRE, capital + 31, CENTRE, base) + [[-9, 38, 16], [3.5, 38, 16], [-9, 59, 13], [3.5, 59, 13]].map(([x, y, h]) => box(CENTRE + x, capital + y, 5.5, h)).join(""), 0.8, "pane");
    let [shafts, flutes, ends] = ["", "", ""];
    for (const k of [-1, -0.42, 0.42, 1]) {
      const [x, r] = [CENTRE + k * (w / 2 - 13), 6];
      shafts += `M${at(x - r)} ${base - 4}L${at(x - r * 0.84)} ${capital + 7}H${at(x + r * 0.84)}L${at(x + r)} ${base - 4}Z`;
      flutes += [[1.2, 1.4], [3, 3.4], [4.2, 4.8]].map(([a, b]) => line(x + a, capital + 7, x + b, base - 4)).join("");
      ends += box(x - r - 1.6, capital + 2, 2 * r + 3.2, 5) + box(x - r - 2, base - 4, 2 * r + 4, 4);
    }
    fill(shafts, "paper", 1.1);
    draw(flutes, 0.7, "shade");
    fill(ends, "paper", 1);
    block(x0 - 2, top, w + 4, capital - top + 2);
    draw(line(x0 - 2, top + 6, x0 + w + 2, top + 6), 0.7);
    fill(`M${x0 - 9} ${top}L${CENTRE} ${top - 31}L${x0 + w + 9} ${top}Z`, "paper", 1.3);
    draw(`M${x0 + 9} ${top - 4}L${CENTRE} ${top - 24.5}L${x0 + w - 9} ${top - 4}Z`, 0.8);
    fill(star(CENTRE, top - 12, 6.4), "gold");
    let steps = "";
    for (let i = 0; i < 4; i++) steps += box(x0 - 4 - i * 5, GROUND - 20 + i * 5, w + 8 + i * 10, 5);
    fill(steps, "paper", 0.9);
  }
  draw(line(100, GROUND, 1340, GROUND), 2.2);
  fill(star(1246, 92, 6) + star(1168, 44, 4) + star(1322, 176, 4.5), "line");

  const onAxis = (t: number): Point => [CENTRE + axis[0] * DOME * t, SPRING - axis[1] * DOME * t];
  return {
    building: joined(building),
    opening,
    /** The telescope lies in its own frame: turned by this, its axis runs along x from the centre of the dome. */
    turned: `translate(${CENTRE} ${SPRING}) rotate(${at((-Math.atan2(axis[1], axis[0]) * 180) / PI)})`,
    inside: tube(0.4, 1.06, 15),
    telescope,
    front: joined(marks),
    sight: line(...onAxis(1.79), ...onAxis(2.06)),
    star: star(...onAxis(2.18), 17),
  };
}

const ellipse = (x: number, y: number, rx: number, ry: number) =>
  `M${at(x - rx)} ${at(y)}a${at(rx)} ${at(ry)} 0 1 0 ${at(2 * rx)} 0a${at(rx)} ${at(ry)} 0 1 0 ${at(-2 * rx)} 0z`;
