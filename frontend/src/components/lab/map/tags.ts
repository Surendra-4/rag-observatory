/** Where the few words on the map go: beside the question, and beside the start of a way through a graph. In the map's pixels. */

import { textWidth, type Box } from "@/components/charts/labels";
import type { Frame, Point } from "./view";

export type Tag = { text: string; left: number; top: number };

/** No words are wider than this. */
export const WIDEST = 280;
const HEIGHT = 26;
/** From the middle of a dot to the words beside it, and what a dot needs for itself. */
const AWAY = 17;
const CLEAR = 13;
/** Between two words. */
const GAP = 4;
/** Words that would lie on more dots than this give way to shorter ones, if those lie on fewer. */
const MANY = 3;

type Place = Tag & { width: number };

/** Where words can stand beside `at`: inside the map, on no dot and not on the words that are there already. The first of `words` and the right side come first. */
function placesFor(at: Point, words: readonly string[], frame: Frame, dots: readonly Point[], other: Place | null): Place[] {
  const edge = frame.margin.y - 8; // off the controls of a narrow map
  return words.flatMap((text) => {
    const width = Math.min(textWidth(text, 14) + 12, WIDEST); // in Castoro at 15 pixels, which is as wide as Hanken Grotesk at 14, with 12 around it
    return [
      { left: at.x + AWAY, top: at.y - HEIGHT / 2 },
      { left: at.x - AWAY - width, top: at.y - HEIGHT / 2 },
      { left: at.x - width / 2, top: at.y - AWAY - HEIGHT },
      { left: at.x - width / 2, top: at.y + AWAY },
    ].map((corner) => ({ text, width, ...corner }));
  }).filter(({ left, top, width }) => (
    left > 6 && left + width < frame.width - 6 && top > edge && top + HEIGHT < frame.height - edge
    && dots.every(({ x, y }) => x < left - CLEAR || x > left + width + CLEAR || y < top - CLEAR || y > top + HEIGHT + CLEAR)
    && (!other || left > other.left + other.width + GAP || left + width < other.left - GAP || top > other.top + HEIGHT + GAP || top + HEIGHT < other.top - GAP)
  ));
}

/**
 * The words beside the question, on the side where they lie on the fewest dots, and "Start" where a way begins. Where the best
 * place for the question's words would leave none for "Start", another side is taken, or the next, shorter words. Words without a
 * place are left out: the key and the sentence under the map say the same.
 */
export function placeTags(frame: Frame, numbers: readonly Point[], asked: { at: Point; words: readonly string[] } | null, start: Point | null, dotsIn: (box: Box) => number = () => 0): { question: Tag | null; start: Tag | null } {
  const starts = (other: Place | null) => (start ? placesFor(start, ["Start"], frame, asked ? [...numbers, asked.at] : numbers, other) : []);
  const covers = ({ left, top, width }: Place) => dotsIn({ x: left, y: top, width, height: HEIGHT });
  const free = asked ? placesFor(asked.at, asked.words, frame, start ? [...numbers, start] : numbers, null).map((place) => ({ place, covered: covers(place) })) : [];
  const rank = ({ place, covered }: (typeof free)[number]) => (covered > MANY ? 100 : asked!.words.indexOf(place.text));
  const places = free.sort((a, b) => rank(a) - rank(b) || a.covered - b.covered).map(({ place }) => place);
  const question = places.find((place) => starts(place).length > 0) ?? places[0] ?? null;
  return { question, start: starts(question)[0] ?? null };
}
