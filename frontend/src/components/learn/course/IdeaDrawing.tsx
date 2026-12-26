import * as React from "react";
import { CORAL, FINE, INK, LINE, PAPER } from "../drawings/marks";

/** Lines of text on a sheet, from the left edge `x`, each as long as it is told. */
const text = (x: number, y: number, lengths: readonly number[]) => lengths.map((length, i) => `M${x} ${y + i * 7}h${length}`).join("");
const Lines = ({ d, found }: { d: string; found?: boolean }) => <path d={d} stroke={found ? CORAL : FINE} strokeWidth={found ? 3 : 2} />;
const Sheet = ({ x = 1, y = 1, width = 74, height = 98 }: { x?: number; y?: number; width?: number; height?: number }) => <rect x={x} y={y} width={width} height={height} fill={PAPER} stroke={INK} strokeWidth={LINE} />;
const Place = ({ x, y, n, small }: { x: number; y: number; n: number; small?: boolean }) => <text x={x} y={y} fontSize={small ? 9 : 12} fontWeight={600} fill={CORAL}>{n}</text>;

const Files = () => (
  <>
    <Sheet x={25} y={1} /><Lines d={text(33, 13, [58, 52, 58, 40, 56, 58, 30])} />
    <Sheet x={13} y={11} /><Lines d={text(21, 23, [58, 50])} /><Lines found d={text(21, 37, [58, 54, 36])} />
    <Sheet x={1} y={21} /><Lines d={text(9, 33, [56, 58, 44])} /><Lines d={text(9, 82, [58, 50, 34])} /><Lines found d={text(9, 57, [58, 48, 56])} />
  </>
);

/** Both stand at the left edge, over their words. */
const Prompt = () => (
  <g transform="translate(-12 0)">
    <Sheet x={13} y={11} width={86} height={108} />
    <Place x={21} y={31} n={1} /><Lines found d={text(33, 24, [58, 54, 36])} />
    <Place x={21} y={60} n={2} /><Lines found d={text(33, 53, [58, 48, 56])} />
    <circle cx={25} cy={92} r={6} fill={PAPER} stroke={CORAL} strokeWidth={LINE} /><circle cx={25} cy={92} r={3} fill={CORAL} />
    <path d={text(38, 89, [52, 34])} stroke={INK} strokeWidth={2} />
  </g>
);

const Answer = () => (
  <g transform="translate(-12 0)">
    <Sheet x={13} y={11} width={86} height={108} />
    <path d={text(21, 28, [68, 60, 46])} stroke={INK} strokeWidth={2} /><Place x={70} y={45} n={1} small />
    <path d={text(21, 60, [66, 70, 30])} stroke={INK} strokeWidth={2} /><Place x={54} y={77} n={2} small />
  </g>
);

const PARTS: readonly { name: string; says: string; Drawing: () => React.ReactNode }[] = [
  { name: "Your files", says: "They were cut into passages beforehand. A search picks those that fit the question.", Drawing: Files },
  { name: "The prompt", says: "The passages that were found, each with a number, and the question.", Drawing: Prompt },
  { name: "The answer", says: "Written by the chat model from what it was given, with the numbers of the passages.", Drawing: Answer },
];

/** What happens to a question, as three sheets of paper: only what was found goes from one to the next. */
export function IdeaDrawing() {
  return (
    <ol className="grid max-w-3xl gap-x-10 gap-y-6 border-t border-accent pt-6 sm:grid-cols-3">
      {PARTS.map(({ name, says, Drawing }, i) => (
        <li key={name} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-5 sm:block">
          <svg aria-hidden="true" viewBox="0 0 112 120" className="block w-full max-w-[8.5rem]"><Drawing /></svg>
          <div className="sm:mt-4">
            <p className="flex items-baseline gap-2 font-semibold"><span className="numeral lining-nums">{i + 1}</span>{name}</p>
            <p className="mt-0.5 text-[0.9375rem] leading-normal text-fg-muted">{says}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
