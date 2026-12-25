/** Puts the name of each mark beside it, so that no name covers another one, a mark or a line, and each is plainly its own mark's. In pixels. */

import { rng } from "@/lib/lab/vectors";

export type Spot = { x: number; y: number };
export type Box = Spot & { width: number; height: number };
export type Line = [from: Spot, to: Spot];

/**
 * The middle of a mark, how far it reaches from there, and how large its name is. Marks that lie on one another count as one
 * here, with all their names: `wide` and `tall` are how far the middles of the outer ones are from the middle of them all.
 */
export type Named = Box & { reach: number; wide?: number; tall?: number };

/** Where a name went. If it had to go far from its mark, `tie` is the line that joins the two. */
export type Placed = Box & { tie: Line | null };

type Place = Placed & { cost: number };

/** Marks nearer to each other than this hide one another. */
export const APART = 12;
/** How far names may move: aside from the mark, in steps that let the names of marks this near to each other stand in one column, and up or down in steps of about a line of text. */
const ASIDE = Array.from({ length: 13 }, (_, i) => 6 + i * APART);
const STEPS = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7];
const STEP = 17;
/** What going a pixel further away is weighed against: covering a square pixel, a line that runs through something, and a name that seems to be another mark's. */
const COVERED = 1000;
const CROSSED = 3000;
const MISTAKEN = 1500;
/** The same where a line says whose name it is. No name can go so far away that the distance alone costs as much. */
const BESIDE = 200;

/** The same marks give the same places. No name lies on what is `taken`, though a line may run across it. `nameless`: marks that get no name, and that no name may cover or seem to belong to. */
export function placeNames(marks: readonly Named[], within: Box, taken: readonly Box[] = [], nameless: readonly Named[] = []): Placed[] {
  const places = marks.map((mark, i) => placesFor(mark, [...marks.filter((_, other) => other !== i), ...nameless], within, taken));
  const cost = (i: number, place: Place, chosen: readonly Place[]) => place.cost + sum(chosen, (name, other) => (other === i ? 0 : clash(place, name)));
  // The best other place for a name, if there is one that costs less than `limit`.
  const better = (i: number, chosen: readonly Place[], limit = Infinity): Place => {
    let [best, least] = [chosen[i], limit];
    for (const place of places[i]) {
      if (place.cost >= least || place === chosen[i]) continue;
      const costs = cost(i, place, chosen);
      if (costs < least) [best, least] = [place, costs];
    }
    return best;
  };
  // Each name in turn moves to where it is least in the way, until none wants to move.
  const settle = (chosen: Place[]): Place[] => {
    for (let round = 0, moved = true; moved && round < 20; round++) {
      moved = false;
      chosen.forEach((place, i) => {
        chosen[i] = better(i, chosen, cost(i, place, chosen));
        moved ||= chosen[i] !== place;
      });
    }
    return chosen;
  };
  const now = settle(places.map((some) => some.reduce((a, b) => (b.cost < a.cost ? b : a))));

  // Where some are stuck in each other's way, one of them moves to its best other place, or now and then to any, and so makes the next one move.
  const random = rng(1);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  let [best, change, least] = [[...now], 0, 0];
  for (let turn = 0; turn < 400; turn++) {
    const stuck = now.flatMap((place, i) => (cost(i, place, now) < BESIDE ? [] : [i]));
    if (!stuck.length) break;
    const i = pick(stuck);
    const place = random() < 0.25 ? pick(places[i]) : better(i, now);
    change += cost(i, place, now) - cost(i, now[i], now);
    now[i] = place;
    if (change < least) [best, least] = [[...now], change];
  }
  return settle(best);
}

/** Every place a name may take: to the right and the left of its mark, over it and under it, with what speaks against each. Of equally good ones the first is taken. */
function placesFor(mark: Named, others: readonly Named[], within: Box, taken: readonly Box[]): Place[] {
  const { x, y, width, height, reach, wide = 0, tall = 0 } = mark;
  const [across, down] = [wide + reach, tall + reach];
  const beside = ASIDE.flatMap((far) => STEPS.flatMap((step) => [x + across + far, x - across - far - width].map((left) => ({ x: left, y: y - height / 2 + step * STEP }))));
  const inLine = STEPS.slice(1).flatMap((step) => [x - width / 2, x - 6, x + 6 - width].map((left) => ({ x: left, y: step < 0 ? y - down - 1 - height + (step + 1) * STEP : y + down + 1 + (step - 1) * STEP })));
  return [...beside, ...inLine].map((corner, i) => {
    const box = { ...corner, width, height };
    const from = middleTowards(box, mark);
    const away = distance(from, box);
    const end = nearest(from, box);
    const edge = { x: from.x + ((end.x - from.x) * reach) / away, y: from.y + ((end.y - from.y) * reach) / away };
    const place: Placed = { ...box, tie: away > reach + 10 ? [edge, end] : null };
    const unclear = others.some((other) => distance(middleTowards(box, other), box) < Math.min(away, reach + 10) + 2);
    const cost = i / 100 + Math.max(away - reach - ASIDE[0], 0)
      + (unclear ? (place.tie ? BESIDE : MISTAKEN) : 0)
      + 2 * COVERED * (width * height - shared(place, within))
      + sum(taken, (box) => COVERED * shared(place, box))
      + sum(others, (other) => COVERED * shared(place, around(other, 3, 0)) + cut(place.tie, around(other, -2, -2)));
    return { ...place, cost };
  });
}

const sum = <T,>(list: readonly T[], of: (item: T, i: number) => number): number => list.reduce((total, item, i) => total + of(item, i), 0);
const around = ({ x, y, reach, wide = 0, tall = 0 }: Named, across: number, down: number): Box => ({ x: x - wide - reach - across, y: y - tall - reach - down, width: 2 * (wide + reach + across), height: 2 * (tall + reach + down) });
/** The middle of a mark. Of marks that count as one, whichever spot between their middles is on the side of the box. */
const middleTowards = (box: Box, mark: Named): Spot => {
  const { x, y, wide = 0, tall = 0 } = mark;
  return nearest(nearest(mark, box), { x: x - wide, y: y - tall, width: 2 * wide, height: 2 * tall });
};
const cut = (line: Line | null, box: Box): number => (line && crosses(line, box) ? CROSSED : 0);
const harm = (place: Placed, box: Box): number => COVERED * shared(place, box) + cut(place.tie, box);
const clash = (a: Placed, b: Placed): number => harm(a, b) + cut(b.tie, a) + (a.tie && b.tie && meet(a.tie, b.tie) ? CROSSED : 0);

/** The point of a box that is nearest to a spot. */
const nearest = ({ x, y }: Spot, box: Box): Spot => ({ x: Math.min(Math.max(x, box.x), box.x + box.width), y: Math.min(Math.max(y, box.y), box.y + box.height) });

/** How far a spot is from a box. */
export function distance(spot: Spot, box: Box): number {
  const to = nearest(spot, box);
  return Math.hypot(to.x - spot.x, to.y - spot.y);
}

/** The area two boxes share. */
export function shared(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** Whether a line runs through a box: whether any part of it lies both between the box's sides and between its top and bottom. */
export function crosses([a, b]: Line, box: Box): boolean {
  const part = (start: number, end: number, low: number, high: number): [number, number] => {
    if (start === end) return start > low && start < high ? [0, 1] : [1, 0];
    const [one, other] = [(low - start) / (end - start), (high - start) / (end - start)];
    return [Math.min(one, other), Math.max(one, other)];
  };
  const [left, right] = part(a.x, b.x, box.x, box.x + box.width);
  const [top, bottom] = part(a.y, b.y, box.y, box.y + box.height);
  return Math.max(left, top, 0) < Math.min(right, bottom, 1);
}

/** Whether two lines cross: whether the ends of each lie on different sides of the other. */
export function meet([a, b]: Line, [c, d]: Line): boolean {
  const side = (from: Spot, to: Spot, spot: Spot) => (to.x - from.x) * (spot.y - from.y) - (to.y - from.y) * (spot.x - from.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Widths of letters in Hanken Grotesk semibold, measured in a browser, as a share of the type size. What is not here is about 0.57, and 1 in other scripts. */
const LETTERS: Array<[RegExp, number]> = [[/[ .,'`|!:;Iijl()[\]{}·’]/, 0.29], [/[-/frt"*–“”]/, 0.41], [/[mwMWOQ@%—]/, 0.86], [/[A-Z&#…]/, 0.69], [/[^\u0000-\u024f\u2000-\u206f]/, 1]];

/** About how wide a text is, on the generous side, without asking the page. Castoro is a little narrower. */
export function textWidth(text: string, size: number): number {
  return sum([...text], (letter) => LETTERS.find(([letters]) => letters.test(letter))?.[1] ?? 0.57) * size;
}
