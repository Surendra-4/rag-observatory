"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { plural } from "@/lib/utils/format";

/**
 * A phone has no room for every column of a table of measures. It begins with those that fit, each of them whole, and a
 * press brings the rest, or puts them away again. `rest`: the class of the cells that are left out until then; `toggle`
 * stands under the table.
 */
export function useRest(howMany: number): { rest: string | undefined; toggle: React.ReactNode } {
  const [all, setAll] = React.useState(false);
  return {
    rest: all ? undefined : "max-sm:hidden",
    toggle: (
      <div className="mt-1 flex justify-end sm:hidden">
        <Button variant="ghost" size="sm" className="-me-4" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Fewer columns" : `Show ${plural(howMany, "more column")}`}</Button>
      </div>
    ),
  };
}
