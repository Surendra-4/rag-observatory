import * as React from "react";
import { Figure } from "@/components/ui/Figure";
import type { IndexKind } from "@/lib/lab/types";
import { Center, CORAL, FINE, Found, INK, line, LINE, Missed, Question, Stored, Way } from "./marks";
import type { Point } from "./plane";

const MIDDLE: Point = [0, 0];
const BLOCK = { x: -4.5, y: -4.5, width: 9, height: 9 };

const SIGNS = {
  question: { words: "The question", drawn: () => <Question at={MIDDLE} /> },
  center: { words: "Center", drawn: () => <Center at={MIDDLE} searched /> },
  plane: { words: "Plane", drawn: () => <path d={line([-8, 4], [8, -4])} stroke={FINE} strokeWidth={LINE} /> },
  way: { words: "The way it took", drawn: () => <Way through={[[-8, 3], [8, -3]]} /> },
  compared: { words: "Compared", drawn: (kind: IndexKind) => <Stored at={MIDDLE} kind={kind} compared /> },
  found: { words: "Found", drawn: () => <Found d={line([-8, 4], [8, -4])} /> },
  missed: { words: "Missed", drawn: (kind: IndexKind) => <><Stored at={MIDDLE} kind={kind} /><Missed at={MIDDLE} /></> },
  number: { words: "The number", drawn: () => <path d="M-10 0h5M5 0h5" stroke={INK} strokeWidth={1.5} strokeLinecap="round" /> },
  step: { words: "Its step", drawn: () => <rect x={-7} y={-3} width={14} height={6} fill={CORAL} /> },
  differs: { words: "How much one number differs", drawn: () => <rect x={-2} y={-8} width={4} height={16} fill={INK} /> },
  sameSide: { words: "On the question’s side", drawn: () => <rect {...BLOCK} fill={INK} /> },
  otherSide: { words: "On the other", drawn: () => <rect {...BLOCK} fill="none" stroke={INK} strokeWidth={1} /> },
};

export type Sign = keyof typeof SIGNS;

/** A picture for the eye, with the signs in it below. What it shows is said in words beside it or under it, so it is not read out. */
export function Picture({ kind, signs = [], children }: { kind: IndexKind; signs?: readonly Sign[]; children: React.ReactNode }) {
  return (
    <div aria-hidden="true">
      {children}
      {signs.length > 0 && (
        <ul className="mt-2.5 flex flex-wrap gap-x-3.5 text-[0.8125rem] text-fg-muted">
          {signs.map((sign) => (
            <li key={sign} className="flex items-center gap-1">
              <svg width="22" height="22" viewBox="-11 -11 22 22">{SIGNS[sign].drawn(kind)}</svg>{SIGNS[sign].words}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The number of the figure, given by whatever knows where on the page it stands. */
export const FigureNumber = React.createContext<number | undefined>(undefined);

/** A drawing with what it shows in words under it. `live` is for one that can be changed: then it is said again after every change. */
export function Captioned({ caption, live, className, children }: { caption: string; live?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <Figure n={React.useContext(FigureNumber)} caption={<p role={live ? "status" : undefined} className="inline">{caption}</p>} className={className}>
      {children}
    </Figure>
  );
}
