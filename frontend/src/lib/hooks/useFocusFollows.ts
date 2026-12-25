"use client";

import * as React from "react";

/** Focus follows a question: to `answer` when it is `asking`, and back to `asker`, the button that asked, when the question goes. */
export function useFocusFollows(asking: boolean, answer: React.RefObject<HTMLElement | null>, asker: React.RefObject<HTMLElement | null>): void {
  const asked = React.useRef(false);
  React.useEffect(() => {
    if (asking) answer.current?.focus();
    else if (asked.current) asker.current?.focus();
    asked.current = asking;
  }, [asking, answer, asker]);
}
