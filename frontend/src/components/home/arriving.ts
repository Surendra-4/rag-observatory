import type { CSSProperties } from "react";
import { cn } from "@/lib/utils/cn";

/**
 * After another question was asked, what belongs to it comes in in the order it was made: the steps one after
 * another, then the answer. The page as it first comes up stands still.
 */
export function arriving(turn: number, place: number, className?: string): { className?: string; style?: CSSProperties } {
  return turn ? { className: cn("rise", className), style: { animationDelay: `${place * 70}ms` } } : { className };
}
