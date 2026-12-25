import * as React from "react";
import { cn } from "@/lib/utils/cn";

const DIGITS = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]] as const;

/** A whole number from 1 on as a roman numeral: 4 is "IV". */
export function roman(n: number): string {
  let [left, out] = [n, ""];
  for (const [value, digit] of DIGITS) for (; left >= value; left -= value) out += digit;
  return out;
}

/**
 * The number of a thing in a list that has an order: a step, a unit of the course. Roman, or `arabic`, in Castoro. A screen
 * reader hears the number, not the letters.
 */
export function Numeral({ n, arabic, className }: { n: number; arabic?: boolean; className?: string }) {
  const look = cn("numeral", className);
  if (arabic) return <span className={cn(look, "lining-nums tabular-nums")}>{n}</span>;
  return <span className={look}><span aria-hidden="true">{roman(n)}</span><span className="sr-only">{n}</span></span>;
}
