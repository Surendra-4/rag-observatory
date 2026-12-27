"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { arrived, useGoing } from "@/lib/going";

/** A fine line at the top of the window while the next page is on its way. A page that comes at once does not show it (`going`). */
export function Going() {
  const pathname = usePathname();
  const going = useGoing();
  React.useEffect(arrived, [pathname]);
  return (
    // It is there from the start, or a screen reader would not hear what is put into it.
    <div role="status">{going && <><span className="sr-only">Opening the page</span><span aria-hidden="true" className="going" /></>}</div>
  );
}
