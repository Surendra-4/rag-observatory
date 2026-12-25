import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** A fine line between two parts. `double` is the press's own, a thick coral line and a thin one: it is only seen, not read out. */
export function Rule({ double, className }: { double?: boolean; className?: string }) {
  return double
    ? <div aria-hidden="true" className={cn("rule-double", className)} />
    : <hr className={cn("border-0 border-t border-border", className)} />;
}
