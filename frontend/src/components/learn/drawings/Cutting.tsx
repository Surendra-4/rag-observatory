import { rng } from "@/lib/lab/vectors";
import { DEFAULTS } from "@/lib/learn/defaults";
import { CORAL, FINE, INK, LINE, PAPER, SKIPPED } from "./marks";
import { Captioned } from "./Picture";

const { chunk_size, overlap } = DEFAULTS.cut;

/** The page: lines of so many characters each, drawn 1 to `SCALE`. */
const PER_LINE = 90;
const LINES = 15;
const LEFT = 12;
const WIDTH = 150;
const TOP = 16;
const PITCH = 11.5;
const PASSAGES = [0, 1, 2].map((i) => {
  const start = i * (chunk_size - overlap);
  return { start, end: Math.min(start + chunk_size, LINES * PER_LINE) };
});

/** What the characters from `start` to `end` cover, line by line. */
const linesFrom = (start: number, end: number) => Array.from({ length: LINES }, (_, i) => {
  const [from, to] = [Math.max(start, i * PER_LINE), Math.min(end, (i + 1) * PER_LINE)].map((at) => LEFT + ((at - i * PER_LINE) / PER_LINE) * WIDTH);
  return to > from ? `M${from.toFixed(1)} ${TOP + i * PITCH}H${to.toFixed(1)}` : "";
}).join("");
const lineOf = (at: number) => Math.floor(at / PER_LINE);

const random = rng(7);
/** A made-up vector for each passage. */
const VECTORS = PASSAGES.map(() => Array.from({ length: 28 }, () => random() * 2 - 1));

/** One page and the passages it is cut into, to the scale of the default settings: what two of them share is in the one colour. */
export function Cutting() {
  return (
    <Captioned className="py-3" caption={`A page cut into passages of up to ${chunk_size} characters. The words in color, up to ${overlap} characters, end one passage and begin the next. Each passage then gets a vector.`}>
      <svg aria-hidden="true" viewBox="0 0 400 192" className="block w-full overflow-visible">
        <rect x={0.5} y={2} width={LEFT * 2 + WIDTH - 1} height={LINES * PITCH + 14} fill={PAPER} stroke={INK} strokeWidth={LINE} />
        <path d={linesFrom(0, LINES * PER_LINE)} stroke={FINE} strokeWidth={2} />
        <path d={PASSAGES.slice(1).map(({ start }) => linesFrom(start, start + overlap)).join("")} stroke={CORAL} strokeWidth={3} />
        {PASSAGES.map(({ start, end }, i) => {
          const [top, bottom] = [TOP + lineOf(start) * PITCH - 4, TOP + lineOf(end - 1) * PITCH + 4];
          const x = LEFT * 2 + WIDTH + 8 + (i % 2) * 9;
          const middle = (top + bottom) / 2;
          return (
            <g key={start}>
              <path d={`M${x} ${top}h5V${bottom}h-5`} fill="none" stroke={INK} strokeWidth={LINE} />
              <path d={`M${x + 5} ${middle}H214`} stroke={SKIPPED} strokeWidth={0.75} />
              <text x={220} y={middle + 4.5} fontSize={13.5} fill={INK}>Passage {i + 1}</text>
              <path d={`M288 ${middle}H400`} stroke={SKIPPED} strokeWidth={0.75} />
              <path d={VECTORS[i].map((n, at) => `M${290 + at * 4} ${middle}v${(-n * 17).toFixed(1)}`).join("")} stroke={INK} strokeWidth={2} />
            </g>
          );
        })}
      </svg>
    </Captioned>
  );
}
