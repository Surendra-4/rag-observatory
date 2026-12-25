import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { Marks } from "./Marks";
import type { Mark } from "./pen";
import styles from "./plates.module.css";

/** The sheet a small plate is printed on. Its size is its own until `className` gives another; the proportion stays. */
export function Plate({ width, height, marks, className, children }: { width: number; height: number; marks: readonly Mark[]; className?: string; children?: ReactNode }) {
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={cn(styles.plate, className)} fill="none" stroke="var(--plate-line)" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <Marks marks={marks} />
      {children}
    </svg>
  );
}
