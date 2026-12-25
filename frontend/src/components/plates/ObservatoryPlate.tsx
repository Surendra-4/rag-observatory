import { useId } from "react";
import { cn } from "@/lib/utils/cn";
import { Marks } from "./Marks";
import { drawObservatory } from "./observatory";
import styles from "./plates.module.css";

const drawing = drawObservatory();

const stops = (name: string, ...at: number[]) => at.map((offset, i) => <stop key={offset} offset={offset} stopColor={`var(--plate-${name}-${i + 1})`} />);

/**
 * The engraving that opens the home page: an observatory, its dome open and its telescope on a star. It fills the width
 * it is given at 1440 : 617. Up to 900 px it stays at a size that can be read and shows its dome, the wings running out at the sides.
 */
export function ObservatoryPlate({ className }: { className?: string }) {
  const id = useId();
  const [dome, deep, wall, cap, slit] = ["dome", "deep", "wall", "cap", "slit"].map((name) => `${id}-${name}`);
  return (
    <div className={cn(styles.crop, className)} aria-hidden="true">
      <svg viewBox="0 13 1440 617" width="1440" height="617" className={cn(styles.plate, styles.observatory)} fill="none" stroke="var(--plate-line)" focusable="false">
        <defs>
          <radialGradient id={dome} gradientUnits="userSpaceOnUse" cx="955" cy="262" r="330">{stops("tone", 0, 0.42, 0.74, 1)}</radialGradient>
          <linearGradient id={deep} gradientUnits="userSpaceOnUse" x1="1010" y1="265" x2="900" y2="450">{stops("deep", 0, 1)}</linearGradient>
          <linearGradient id={wall} gradientUnits="userSpaceOnUse" x1="844" y1="0" x2="1236" y2="0">{stops("wall", 0, 0.2, 0.42, 0.7, 1)}</linearGradient>
          <linearGradient id={cap} x1="0" y1="0" x2="1" y2="0.35">{stops("tone", 0, 0.5, 1)}</linearGradient>
          <clipPath id={slit}><path d={drawing.opening} /></clipPath>
        </defs>
        <Marks marks={drawing.building} gradients={id} />
        <g clipPath={`url(#${slit})`}><g transform={drawing.turned}><Marks marks={drawing.inside} /></g></g>
        <g transform={drawing.turned}><Marks marks={drawing.telescope} /></g>
        <Marks marks={drawing.front} />
        <path className={styles.sight} d={drawing.sight} stroke="var(--plate-gold)" strokeWidth="1.3" strokeDasharray="1 5" strokeLinecap="round" />
        <path className={styles.star} d={drawing.star} fill="var(--plate-gold)" stroke="none" />
      </svg>
    </div>
  );
}
