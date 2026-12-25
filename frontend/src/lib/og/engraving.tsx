import { isValidElement, type ReactNode } from "react";
import { FindingsPlate } from "@/components/plates/FindingsPlate";
import { LearnPlate } from "@/components/plates/LearnPlate";
import { Marks } from "@/components/plates/Marks";
import { drawObservatory } from "@/components/plates/observatory";
import { INKS } from "./paper";

/** The inks of components/plates/plates.module.css on light paper. */
const LINE = "rgb(201 55 19)";
export const PLATE_INKS: Readonly<Record<string, string>> = {
  line: LINE,
  shade: LINE,
  paper: INKS.surface,
  wash: "rgb(255 228 214)",
  glass: INKS["accent-strong"],
  gold: INKS.gold,
  pane: INKS.surface,
  lens: INKS["accent-strong"],
  glint: INKS.surface,
  cloth: INKS["accent-strong"],
  foil: "rgb(255 214 194)",
  ray: "rgb(255 214 150)",
  "tone-1": "rgb(255 246 240)",
  "tone-2": "rgb(255 220 200)",
  "tone-3": "rgb(255 179 138)",
  "tone-4": "rgb(255 154 80)",
  "wall-1": "rgb(255 241 233)",
  "wall-2": "rgb(255 255 255)",
  "wall-3": "rgb(255 255 255)",
  "wall-4": "rgb(255 237 226)",
  "wall-5": "rgb(255 203 172)",
  "deep-1": "rgb(138 31 7)",
  "deep-2": "rgb(190 53 18)",
};

/** SVG names these as React does, and every other attribute with a hyphen. */
const AS_THEY_ARE = new Set(["viewBox", "gradientUnits"]);

const inked = (value: string): string =>
  value.replace(/var\(--plate-([\w-]+)\)/g, (_, name: string) => {
    if (!PLATE_INKS[name]) throw new Error(`A plate is drawn with “${name}”, which lib/og/engraving.tsx does not know.`);
    return PLATE_INKS[name];
  });

/** A drawing as the text of an SVG file, in the light inks: a picture has no style sheet. It takes elements and plain functions of them, without hooks. */
function svgText(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(svgText).join("");
  if (!isValidElement<Record<string, unknown>>(node)) return "";
  const { type, props } = node;
  if (typeof type === "function") return svgText((type as (props: object) => ReactNode)(props));
  const inside = svgText(props.children as ReactNode);
  if (typeof type !== "string") return inside;
  const attributes = Object.entries(props).flatMap(([name, value]) =>
    name === "children" || name === "className" || name.startsWith("aria") || value === undefined || value === false
      ? []
      : [` ${AS_THEY_ARE.has(name) ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}="${inked(String(value))}"`],
  );
  return `<${type}${type === "svg" ? ' xmlns="http://www.w3.org/2000/svg"' : ""}${attributes.join("")}>${inside}</${type}>`;
}

/** A drawing for an `img`, with the size it was made in. */
export type Drawing = { src: string; width: number; height: number };

const dataUri = (drawing: ReactNode): string => `data:image/svg+xml;base64,${Buffer.from(svgText(drawing)).toString("base64")}`;

export const learnPlate = (): Drawing => ({ src: dataUri(<LearnPlate />), width: 264, height: 240 });
export const findingsPlate = (): Drawing => ({ src: dataUri(<FindingsPlate />), width: 344, height: 220 });

const stops = (name: string, ...at: number[]) => at.map((offset, i) => <stop key={offset} offset={offset} stopColor={`var(--plate-${name}-${i + 1})`} />);

/** What is shown of the plate, in its own units: from over the star to the ground, and from the end of the long wing to the middle of the dome. */
const [TOP, FOOT] = [28, 628];
const [LEFT, CENTRE] = [100, 1040];

/**
 * The observatory of the home page with its dome in the middle: the long wing stands at both sides, the right one its mirror
 * image. So it fills the width of a picture, and what an app cuts to a square still shows the dome.
 */
export function observatory(): Drawing {
  const { building, opening, turned, inside, telescope, front, sight, star } = drawObservatory();
  const all = (
    <>
      <Marks marks={building} gradients="plate" />
      <g clipPath="url(#plate-slit)"><g transform={turned}><Marks marks={inside} /></g></g>
      <g transform={turned}><Marks marks={telescope} /></g>
      <Marks marks={front} />
    </>
  );
  const width = 2 * (CENTRE - LEFT);
  return {
    width,
    height: FOOT - TOP,
    src: dataUri(
      <svg viewBox={`${LEFT} ${TOP} ${width} ${FOOT - TOP}`} width={width} height={FOOT - TOP} fill="none" stroke="var(--plate-line)">
        <defs>
          <radialGradient id="plate-dome" gradientUnits="userSpaceOnUse" cx="955" cy="262" r="330">{stops("tone", 0, 0.42, 0.74, 1)}</radialGradient>
          <linearGradient id="plate-deep" gradientUnits="userSpaceOnUse" x1="1010" y1="265" x2="900" y2="450">{stops("deep", 0, 1)}</linearGradient>
          <linearGradient id="plate-wall" gradientUnits="userSpaceOnUse" x1="844" y1="0" x2="1236" y2="0">{stops("wall", 0, 0.2, 0.42, 0.7, 1)}</linearGradient>
          <linearGradient id="plate-cap" x1="0" y1="0" x2="1" y2="0.35">{stops("tone", 0, 0.5, 1)}</linearGradient>
          <clipPath id="plate-slit"><path d={opening} /></clipPath>
          {/* The wing, and what stands in the middle. */}
          <clipPath id="plate-wing"><path d="M90 480H848V640H90Z" /></clipPath>
          <clipPath id="plate-middle"><path d="M0 0H1400V400H1250V500H1238V606H1243V640H0Z" /></clipPath>
        </defs>
        <g clipPath="url(#plate-wing)" transform={`translate(${2 * CENTRE} 0) scale(-1 1)`}>{all}</g>
        <g clipPath="url(#plate-middle)">{all}</g>
        <path d={sight} stroke="var(--plate-gold)" strokeWidth="2" strokeDasharray="1 6" strokeLinecap="round" />
        <path d={star} fill="var(--plate-gold)" stroke="none" />
      </svg>,
    ),
  };
}
